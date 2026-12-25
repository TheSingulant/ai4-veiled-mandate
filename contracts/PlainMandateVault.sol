// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @title Plain Mandate Vault (demo-only "before" baseline)
/// @author The Singulant
/// @notice The same Rulebook mandate logic as AI4VeiledMandateVault, but with every limit, amount,
///         balance and verdict stored or emitted in PLAINTEXT. It exists only to show, side by side,
///         what a public observer learns from a conventional on-chain mandate.
contract PlainMandateVault is EIP712 {
    using SafeERC20 for IERC20;

    enum Verdict {
        NONE,
        ALLOW,
        HOLD,
        BLOCK
    }

    struct PaymentRequest {
        bytes32 agentId;
        address agent;
        address payee;
        uint256 amount;
        bytes32 requestId;
        uint256 nonce;
        uint64 expiry;
    }

    struct Mandate {
        address principal;
        address agent;
        string ai4Name;
        uint256 perPaymentCap;
        uint256 dailyCap;
        uint256 approvalThreshold;
        uint256 spentToday;
        uint256 balance;
        uint64 dayIndex;
        uint64 expiry;
        bool revoked;
        bool exists;
    }

    struct PayeeDay {
        uint256 spent;
        uint64 dayIndex;
    }

    bytes32 public constant PAYMENT_REQUEST_TYPEHASH = keccak256(
        "PaymentRequest(bytes32 agentId,address agent,address payee,uint256 amount,bytes32 requestId,uint256 nonce,uint64 expiry)"
    );

    IERC20 public immutable token;

    mapping(bytes32 agentId => Mandate) public mandates;
    mapping(bytes32 agentId => mapping(address payee => bool)) public payeeAllowed;
    mapping(bytes32 agentId => mapping(address payee => PayeeDay)) public payeeDay;
    mapping(bytes32 agentId => mapping(uint256 nonce => bool)) public nonceUsed;
    mapping(bytes32 agentId => mapping(bytes32 requestId => bool)) public approvalGranted;
    mapping(bytes32 requestId => bool) public requestSeen;

    event MandateCreated(bytes32 indexed agentId, address indexed principal, address indexed agent, string ai4Name);
    event MandateUpdated(
        bytes32 indexed agentId, uint256 perPaymentCap, uint256 dailyCap, uint256 approvalThreshold
    );
    event PayeeAllowlistSet(bytes32 indexed agentId, address indexed payee, bool allowed);
    event AgentFunded(bytes32 indexed agentId, address indexed from, uint256 amount, uint256 balance);
    event MandateRevoked(bytes32 indexed agentId);
    event RequestApproved(bytes32 indexed agentId, bytes32 indexed requestId);
    event PaymentDecided(
        bytes32 indexed requestId,
        bytes32 indexed agentId,
        address indexed payee,
        uint256 requestedAmount,
        uint256 transferred,
        Verdict verdict,
        uint256 spentTodayAfter,
        uint256 balanceAfter
    );

    error MandateExists(bytes32 agentId);
    error UnknownMandate(bytes32 agentId);
    error NotPrincipal(bytes32 agentId);
    error NotAgent(bytes32 agentId);
    error MandateIsRevoked(bytes32 agentId);
    error MandateExpired(bytes32 agentId, uint64 expiry);
    error PayeeNotAllowed(bytes32 agentId, address payee);
    error RequestMismatch();
    error RequestExpired(uint64 expiry);
    error NonceUsed(bytes32 agentId, uint256 nonce);
    error RequestIdUsed(bytes32 requestId);
    error BadAgentSignature();

    constructor(IERC20 token_) EIP712("AI4 Plain Mandate (baseline)", "1") {
        token = token_;
    }

    function agentIdFor(string calldata ai4Name) public pure returns (bytes32) {
        return keccak256(bytes(ai4Name));
    }

    modifier onlyPrincipal(bytes32 agentId) {
        if (!mandates[agentId].exists) revert UnknownMandate(agentId);
        if (mandates[agentId].principal != msg.sender) revert NotPrincipal(agentId);
        _;
    }

    function createMandate(string calldata ai4Name, address agent, uint64 expiry) external returns (bytes32 agentId) {
        agentId = agentIdFor(ai4Name);
        if (mandates[agentId].exists) revert MandateExists(agentId);
        Mandate storage m = mandates[agentId];
        m.exists = true;
        m.principal = msg.sender;
        m.agent = agent;
        m.ai4Name = ai4Name;
        m.expiry = expiry;
        m.dayIndex = uint64(block.timestamp / 1 days);
        emit MandateCreated(agentId, msg.sender, agent, ai4Name);
    }

    function setLimits(bytes32 agentId, uint256 perPaymentCap, uint256 dailyCap, uint256 approvalThreshold)
        external
        onlyPrincipal(agentId)
    {
        Mandate storage m = mandates[agentId];
        m.perPaymentCap = perPaymentCap;
        m.dailyCap = dailyCap;
        m.approvalThreshold = approvalThreshold;
        emit MandateUpdated(agentId, perPaymentCap, dailyCap, approvalThreshold);
    }

    function setPayeeAllowed(bytes32 agentId, address payee, bool allowed) external onlyPrincipal(agentId) {
        payeeAllowed[agentId][payee] = allowed;
        emit PayeeAllowlistSet(agentId, payee, allowed);
    }

    function fundAgent(bytes32 agentId, uint256 amount) external onlyPrincipal(agentId) {
        token.safeTransferFrom(msg.sender, address(this), amount);
        mandates[agentId].balance += amount;
        emit AgentFunded(agentId, msg.sender, amount, mandates[agentId].balance);
    }

    function revoke(bytes32 agentId) external onlyPrincipal(agentId) {
        mandates[agentId].revoked = true;
        emit MandateRevoked(agentId);
    }

    function approveRequest(bytes32 agentId, bytes32 requestId) external onlyPrincipal(agentId) {
        approvalGranted[agentId][requestId] = true;
        emit RequestApproved(agentId, requestId);
    }

    function hashPaymentRequest(PaymentRequest calldata req) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    PAYMENT_REQUEST_TYPEHASH,
                    req.agentId,
                    req.agent,
                    req.payee,
                    req.amount,
                    req.requestId,
                    req.nonce,
                    req.expiry
                )
            )
        );
    }

    /// @dev Mirrors the veiled vault's settlement: policy failures do not revert, they transfer 0 and
    ///      record a verdict. Unlike the veiled vault, the verdict and amounts are public here.
    function pay(bytes32 agentId, address payee, uint256 amount, PaymentRequest calldata req, bytes calldata agentSig)
        external
        returns (Verdict verdict)
    {
        Mandate storage m = mandates[agentId];
        if (!m.exists) revert UnknownMandate(agentId);
        if (msg.sender != m.agent) revert NotAgent(agentId);
        if (m.revoked) revert MandateIsRevoked(agentId);
        if (block.timestamp > m.expiry) revert MandateExpired(agentId, m.expiry);
        if (!payeeAllowed[agentId][payee]) revert PayeeNotAllowed(agentId, payee);
        if (req.agentId != agentId || req.agent != m.agent || req.payee != payee || req.amount != amount) {
            revert RequestMismatch();
        }
        if (block.timestamp > req.expiry) revert RequestExpired(req.expiry);
        if (nonceUsed[agentId][req.nonce]) revert NonceUsed(agentId, req.nonce);
        if (requestSeen[req.requestId]) revert RequestIdUsed(req.requestId);
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(hashPaymentRequest(req), agentSig);
        if (err != ECDSA.RecoverError.NoError || signer != m.agent) revert BadAgentSignature();
        nonceUsed[agentId][req.nonce] = true;
        requestSeen[req.requestId] = true;

        uint64 today = uint64(block.timestamp / 1 days);
        if (m.dayIndex != today) {
            m.dayIndex = today;
            m.spentToday = 0;
        }
        PayeeDay storage pd = payeeDay[agentId][payee];
        uint256 payeePrev = pd.dayIndex == today ? pd.spent : 0;

        bool hardOk = amount > 0 && amount <= m.perPaymentCap && m.spentToday + amount <= m.dailyCap
            && amount <= m.balance;
        bool approved = payeePrev + amount <= m.approvalThreshold || approvalGranted[agentId][req.requestId];

        uint256 sent = 0;
        if (hardOk && approved) {
            sent = amount;
            verdict = Verdict.ALLOW;
        } else if (hardOk) {
            verdict = Verdict.HOLD;
        } else {
            verdict = Verdict.BLOCK;
        }
        m.balance -= sent;
        m.spentToday += sent;
        pd.spent = payeePrev + sent;
        pd.dayIndex = today;
        if (sent > 0) token.safeTransfer(payee, sent);

        emit PaymentDecided(
            req.requestId, agentId, payee, amount, sent, verdict, m.spentToday, m.balance
        );
    }
}
