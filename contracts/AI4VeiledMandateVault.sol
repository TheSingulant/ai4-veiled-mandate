// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaMultiChainConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @title AI4 Veiled Mandate
/// @author The Singulant
/// @notice Confidential spending-mandate enforcement for .ai4 agent identities on Zama FHEVM.
///         A principal funds an agent vault in an ERC-7984 confidential token (cUSDC) and sets an
///         ENCRYPTED Rulebook mandate: per-payment cap, daily cap, and per-payee approval threshold.
///         The agent submits EIP-712 signed payment requests with an encrypted amount. The vault
///         evaluates the mandate on ciphertexts and settles a failed policy check as an encrypted
///         zero instead of reverting, so neither revert data nor a public verdict leaks the secret
///         limits. The verdict (ALLOW / HOLD / BLOCK) is itself an encrypted value that the
///         principal, the agent (which learns its own outcome) and an optional auditor can decrypt.
/// @dev    Reverts are reserved for facts that are already public: caller identity, signature,
///         nonce, request expiry, payee allowlist membership, mandate expiry and revocation.
contract AI4VeiledMandateVault is ZamaMultiChainConfig, EIP712 {
    // ---------------------------------------------------------------- types

    enum Verdict {
        NONE, // 0
        ALLOW, // 1: transferred the requested amount
        HOLD, // 2: per-payee cumulative total crossed the encrypted approval threshold; encrypted 0 sent
        BLOCK // 3: over per-payment cap, over daily cap, insufficient vault balance, or zero amount; encrypted 0 sent
    }

    struct PaymentRequest {
        bytes32 agentId;
        address agent;
        address payee;
        bytes32 amountHandle; // externalEuint64 handle of the encrypted amount (binds signature to ciphertext)
        bytes32 requestId;
        uint256 nonce;
        uint64 expiry;
    }

    struct Mandate {
        address principal;
        address agent;
        address auditor; // optional; address(0) = none
        string ai4Name; // lookup anchor only; spending authority comes from this mandate
        euint64 perPaymentCap; // encrypted
        euint64 dailyCap; // encrypted
        euint64 approvalThreshold; // encrypted
        euint64 spentToday; // encrypted
        euint64 balance; // encrypted vault balance owned by this mandate
        uint64 dayIndex; // plaintext UTC day
        uint64 expiry;
        bool revoked;
        bool exists;
    }

    struct PayeeDay {
        euint64 spent; // encrypted cumulative amount sent to this payee in dayIndex
        uint64 dayIndex;
    }

    struct Receipt {
        bytes32 requestId;
        bytes32 agentId;
        address agent;
        address payee;
        bytes32 requestDigest;
        euint64 transferred; // encrypted
        euint8 verdict; // encrypted Verdict code
        uint64 timestamp;
        uint64 nonce;
    }

    // ---------------------------------------------------------------- storage

    bytes32 public constant PAYMENT_REQUEST_TYPEHASH = keccak256(
        "PaymentRequest(bytes32 agentId,address agent,address payee,bytes32 amountHandle,bytes32 requestId,uint256 nonce,uint64 expiry)"
    );

    IERC7984 public immutable token;

    mapping(bytes32 agentId => Mandate) private _mandates;
    mapping(bytes32 agentId => mapping(address payee => bool)) public payeeAllowed;
    mapping(bytes32 agentId => mapping(address payee => PayeeDay)) private _payeeDay;
    mapping(bytes32 agentId => mapping(uint256 nonce => bool)) public nonceUsed;
    /// @dev True once the principal approved this requestId (see getApproval for the bound payee and max amount).
    mapping(bytes32 agentId => mapping(bytes32 requestId => bool)) public approvalGranted;
    /// @notice A principal approval is bound to one requestId, one payee and an encrypted maximum amount.
    struct RequestApproval {
        address payee; // public, like every payee address
        euint64 maxAmount; // encrypted; the approved request may move at most this amount
        bool granted;
    }
    mapping(bytes32 agentId => mapping(bytes32 requestId => RequestApproval)) private _approvals;
    mapping(bytes32 requestId => Receipt) private _receipts;
    mapping(bytes32 agentId => bytes32[]) private _requestIds;

    // ---------------------------------------------------------------- events (handles only for secret values)

    event MandateCreated(bytes32 indexed agentId, address indexed principal, address indexed agent, string ai4Name);
    event MandateUpdated(
        bytes32 indexed agentId,
        bytes32 perPaymentCapHandle,
        bytes32 dailyCapHandle,
        bytes32 approvalThresholdHandle,
        uint64 expiry,
        address auditor
    );
    event PayeeAllowlistSet(bytes32 indexed agentId, address indexed payee, bool allowed);
    event AgentFunded(bytes32 indexed agentId, address indexed from, bytes32 amountHandle, bytes32 balanceHandle);
    event MandateRevoked(bytes32 indexed agentId);
    event MandateRestored(bytes32 indexed agentId);
    event RequestApproved(bytes32 indexed agentId, bytes32 indexed requestId, address indexed payee, bytes32 maxAmountHandle);
    /// @notice The auditor address changed. FHE ACL grants are NOT revoked: see setAuditor.
    event AuditorUpdated(bytes32 indexed agentId, address indexed previousAuditor, address indexed newAuditor);
    event PaymentDecided(
        bytes32 indexed requestId,
        bytes32 indexed agentId,
        address indexed payee,
        address agent,
        bytes32 transferredHandle,
        bytes32 verdictHandle,
        bytes32 requestDigest,
        uint256 nonce
    );
    event Withdrawn(bytes32 indexed agentId, address indexed to, bytes32 amountHandle);

    // ---------------------------------------------------------------- errors (public facts only)

    error MandateExists(bytes32 agentId);
    error UnknownMandate(bytes32 agentId);
    error NotPrincipal(bytes32 agentId);
    error NotAgent(bytes32 agentId);
    error InvalidName(string ai4Name);
    error InvalidAgent();
    error InvalidPayee();
    error MandateIsRevoked(bytes32 agentId);
    error MandateExpired(bytes32 agentId, uint64 expiry);
    error PayeeNotAllowed(bytes32 agentId, address payee);
    error RequestMismatch();
    error RequestExpired(uint64 expiry);
    error NonceUsed(bytes32 agentId, uint256 nonce);
    error RequestIdUsed(bytes32 requestId);
    error BadAgentSignature();
    error AmountNotAllowed();
    error UnknownReceipt(bytes32 requestId);

    constructor(IERC7984 token_) EIP712("AI4 Veiled Mandate", "1") {
        token = token_;
    }

    // ---------------------------------------------------------------- helpers

    /// @notice agentId = keccak256(normalized .ai4 name). The name is a lookup anchor only.
    function agentIdFor(string calldata ai4Name) public pure returns (bytes32) {
        return keccak256(bytes(ai4Name));
    }

    function _mandate(bytes32 agentId) internal view returns (Mandate storage m) {
        m = _mandates[agentId];
        if (!m.exists) revert UnknownMandate(agentId);
    }

    modifier onlyPrincipal(bytes32 agentId) {
        if (_mandate(agentId).principal != msg.sender) revert NotPrincipal(agentId);
        _;
    }

    function _grantPrincipalAndAuditor(Mandate storage m, euint64 h) internal {
        FHE.allowThis(h);
        FHE.allow(h, m.principal);
        if (m.auditor != address(0)) FHE.allow(h, m.auditor);
    }

    function _rollDay(Mandate storage m) internal {
        uint64 today = uint64(block.timestamp / 1 days);
        if (m.dayIndex != today) {
            m.dayIndex = today;
            m.spentToday = FHE.asEuint64(0);
            _grantPrincipalAndAuditor(m, m.spentToday);
        }
    }

    function _isAi4Name(string calldata n) internal pure returns (bool) {
        bytes calldata b = bytes(n);
        if (b.length < 5 || b.length > 64) return false;
        return b[b.length - 4] == "." && b[b.length - 3] == "a" && b[b.length - 2] == "i" && b[b.length - 1] == "4";
    }

    // ---------------------------------------------------------------- principal: mandate lifecycle

    function createMandate(string calldata ai4Name, address agent, address auditor, uint64 expiry)
        external
        returns (bytes32 agentId)
    {
        if (!_isAi4Name(ai4Name)) revert InvalidName(ai4Name);
        if (agent == address(0)) revert InvalidAgent();
        agentId = agentIdFor(ai4Name);
        if (_mandates[agentId].exists) revert MandateExists(agentId);
        Mandate storage m = _mandates[agentId];
        m.exists = true;
        m.principal = msg.sender;
        m.agent = agent;
        m.auditor = auditor;
        m.ai4Name = ai4Name;
        m.expiry = expiry;
        m.dayIndex = uint64(block.timestamp / 1 days);
        m.perPaymentCap = FHE.asEuint64(0);
        m.dailyCap = FHE.asEuint64(0);
        m.approvalThreshold = FHE.asEuint64(0);
        m.spentToday = FHE.asEuint64(0);
        m.balance = FHE.asEuint64(0);
        _grantPrincipalAndAuditor(m, m.perPaymentCap);
        _grantPrincipalAndAuditor(m, m.dailyCap);
        _grantPrincipalAndAuditor(m, m.approvalThreshold);
        _grantPrincipalAndAuditor(m, m.spentToday);
        _grantPrincipalAndAuditor(m, m.balance);
        emit MandateCreated(agentId, msg.sender, agent, ai4Name);
    }

    /// @notice Sets the three encrypted limits in one input proof (encrypted client-side by the principal).
    function setLimits(
        bytes32 agentId,
        externalEuint64 encPerPaymentCap,
        externalEuint64 encDailyCap,
        externalEuint64 encApprovalThreshold,
        bytes calldata inputProof
    ) external onlyPrincipal(agentId) {
        Mandate storage m = _mandates[agentId];
        m.perPaymentCap = FHE.fromExternal(encPerPaymentCap, inputProof);
        m.dailyCap = FHE.fromExternal(encDailyCap, inputProof);
        m.approvalThreshold = FHE.fromExternal(encApprovalThreshold, inputProof);
        _grantPrincipalAndAuditor(m, m.perPaymentCap);
        _grantPrincipalAndAuditor(m, m.dailyCap);
        _grantPrincipalAndAuditor(m, m.approvalThreshold);
        emit MandateUpdated(
            agentId,
            FHE.toBytes32(m.perPaymentCap),
            FHE.toBytes32(m.dailyCap),
            FHE.toBytes32(m.approvalThreshold),
            m.expiry,
            m.auditor
        );
    }

    function setExpiry(bytes32 agentId, uint64 expiry) external onlyPrincipal(agentId) {
        _mandates[agentId].expiry = expiry;
    }

    function setPayeeAllowed(bytes32 agentId, address payee, bool allowed) external onlyPrincipal(agentId) {
        if (payee == address(0)) revert InvalidPayee();
        payeeAllowed[agentId][payee] = allowed;
        emit PayeeAllowlistSet(agentId, payee, allowed);
    }

    /// @notice Moves confidential tokens from the principal into this mandate's vault balance.
    ///         The principal must first call token.setOperator(vault, until).
    function fundAgent(bytes32 agentId, externalEuint64 encAmount, bytes calldata inputProof)
        external
        onlyPrincipal(agentId)
    {
        Mandate storage m = _mandates[agentId];
        euint64 amount = FHE.fromExternal(encAmount, inputProof);
        FHE.allowTransient(amount, address(token));
        euint64 received = token.confidentialTransferFrom(msg.sender, address(this), amount);
        m.balance = FHE.add(m.balance, received);
        _grantPrincipalAndAuditor(m, m.balance);
        emit AgentFunded(agentId, msg.sender, FHE.toBytes32(received), FHE.toBytes32(m.balance));
    }

    function revoke(bytes32 agentId) external onlyPrincipal(agentId) {
        _mandates[agentId].revoked = true;
        emit MandateRevoked(agentId);
    }

    function restore(bytes32 agentId) external onlyPrincipal(agentId) {
        _mandates[agentId].revoked = false;
        emit MandateRestored(agentId);
    }

    /// @notice Pre-approves one specific requestId, bound to one payee and an encrypted maximum amount,
    ///         so that request may exceed the encrypted approval threshold.
    /// @dev    The override applies only when the submitted request pays the approved payee and its encrypted
    ///         amount is <= the approved maximum. Otherwise the request is evaluated as if unapproved
    ///         (HOLD above the threshold). The maximum stays encrypted; only the principal (and the current
    ///         auditor) can decrypt it. Hard limits (per-payment cap, daily cap, balance, non-zero) are never bypassed.
    ///         A HOLD is final: the held requestId is consumed, so the agent submits a NEW request with a
    ///         fresh nonce and a fresh requestId, and the principal approves that new requestId.
    ///         Calling again for the same requestId replaces the earlier approval.
    function approveRequest(
        bytes32 agentId,
        bytes32 requestId,
        address payee,
        externalEuint64 encMaxAmount,
        bytes calldata inputProof
    ) external onlyPrincipal(agentId) {
        if (payee == address(0)) revert InvalidPayee();
        Mandate storage m = _mandates[agentId];
        RequestApproval storage a = _approvals[agentId][requestId];
        a.payee = payee;
        a.maxAmount = FHE.fromExternal(encMaxAmount, inputProof);
        a.granted = true;
        approvalGranted[agentId][requestId] = true;
        FHE.allowThis(a.maxAmount);
        FHE.allow(a.maxAmount, m.principal);
        if (m.auditor != address(0)) FHE.allow(a.maxAmount, m.auditor);
        emit RequestApproved(agentId, requestId, payee, FHE.toBytes32(a.maxAmount));
    }

    /// @notice Assigns, replaces or removes (address(0)) the optional auditor.
    /// @dev    Prospective only. A newly assigned auditor is granted the five current mandate handles
    ///         (per-payment cap, daily cap, approval threshold, spent today, balance) and is granted
    ///         receipts, per-payee spend and approvals created AFTER the assignment. Earlier receipts are
    ///         not shared automatically. Removing or replacing an auditor stops grants on future handles,
    ///         but FHE ACL permissions cannot be revoked: a former auditor keeps the ability to decrypt
    ///         every handle it was granted while assigned. Handles are replaced when values change, so
    ///         later values are not readable by a removed auditor, but anything already disclosed stays disclosed.
    function setAuditor(bytes32 agentId, address auditor) external onlyPrincipal(agentId) {
        Mandate storage m = _mandates[agentId];
        address previous = m.auditor;
        m.auditor = auditor;
        if (auditor != address(0)) {
            FHE.allow(m.perPaymentCap, auditor);
            FHE.allow(m.dailyCap, auditor);
            FHE.allow(m.approvalThreshold, auditor);
            FHE.allow(m.spentToday, auditor);
            FHE.allow(m.balance, auditor);
        }
        emit AuditorUpdated(agentId, previous, auditor);
    }

    /// @notice Principal withdraws up to the mandate's vault balance (encrypted; sends what is available).
    function withdraw(bytes32 agentId, address to, externalEuint64 encAmount, bytes calldata inputProof)
        external
        onlyPrincipal(agentId)
    {
        if (to == address(0)) revert InvalidPayee();
        Mandate storage m = _mandates[agentId];
        euint64 want = FHE.fromExternal(encAmount, inputProof);
        euint64 capped = FHE.select(FHE.le(want, m.balance), want, m.balance);
        FHE.allowTransient(capped, address(token));
        euint64 sent = token.confidentialTransfer(to, capped);
        m.balance = FHE.sub(m.balance, sent);
        _grantPrincipalAndAuditor(m, m.balance);
        emit Withdrawn(agentId, to, FHE.toBytes32(sent));
    }

    // ---------------------------------------------------------------- agent: payments

    function hashPaymentRequest(PaymentRequest calldata req) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    PAYMENT_REQUEST_TYPEHASH,
                    req.agentId,
                    req.agent,
                    req.payee,
                    req.amountHandle,
                    req.requestId,
                    req.nonce,
                    req.expiry
                )
            )
        );
    }

    /// @notice Agent-submitted payment. Public-fact failures revert; secret-dependent failures settle
    ///         as an encrypted zero with an encrypted verdict.
    function pay(
        bytes32 agentId,
        address payee,
        externalEuint64 encAmount,
        bytes calldata inputProof,
        PaymentRequest calldata req,
        bytes calldata agentSig
    ) external returns (bytes32 requestId) {
        Mandate storage m = _mandate(agentId);
        if (msg.sender != m.agent) revert NotAgent(agentId);
        if (m.revoked) revert MandateIsRevoked(agentId);
        if (block.timestamp > m.expiry) revert MandateExpired(agentId, m.expiry);
        if (!payeeAllowed[agentId][payee]) revert PayeeNotAllowed(agentId, payee);
        if (
            req.agentId != agentId || req.agent != m.agent || req.payee != payee
                || req.amountHandle != externalEuint64.unwrap(encAmount)
        ) revert RequestMismatch();
        if (block.timestamp > req.expiry) revert RequestExpired(req.expiry);
        if (nonceUsed[agentId][req.nonce]) revert NonceUsed(agentId, req.nonce);
        if (_receipts[req.requestId].timestamp != 0) revert RequestIdUsed(req.requestId);

        bytes32 digest = hashPaymentRequest(req);
        (address signer, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, agentSig);
        if (err != ECDSA.RecoverError.NoError || signer != m.agent) revert BadAgentSignature();

        nonceUsed[agentId][req.nonce] = true;
        requestId = req.requestId;

        euint64 amount = FHE.fromExternal(encAmount, inputProof);
        _rollDay(m);

        // per-payee cumulative total for today (encrypted split-payment / structuring detection)
        PayeeDay storage pd = _payeeDay[agentId][payee];
        euint64 payeePrev = (pd.dayIndex == m.dayIndex && FHE.isInitialized(pd.spent)) ? pd.spent : FHE.asEuint64(0);
        euint64 payeeNext = FHE.add(payeePrev, amount);
        euint64 dayNext = FHE.add(m.spentToday, amount);

        ebool nonZero = FHE.gt(amount, 0);
        ebool okCap = FHE.le(amount, m.perPaymentCap);
        ebool okDaily = FHE.and(FHE.le(dayNext, m.dailyCap), FHE.ge(dayNext, m.spentToday)); // ge guards wraparound
        ebool okBal = FHE.le(amount, m.balance);
        ebool withinThreshold =
            FHE.and(FHE.le(payeeNext, m.approvalThreshold), FHE.ge(payeeNext, payeePrev)); // ge guards wraparound
        // principal approval counts only for the approved payee and only up to the approved encrypted maximum
        RequestApproval storage ap = _approvals[agentId][requestId];
        bool boundToPayee = ap.granted && ap.payee == payee;
        euint64 approvedMax = boundToPayee ? ap.maxAmount : FHE.asEuint64(0);
        ebool approvalApplies = FHE.and(FHE.asEbool(boundToPayee), FHE.le(amount, approvedMax));
        ebool approved = FHE.or(withinThreshold, approvalApplies);

        ebool hardOk = FHE.and(FHE.and(nonZero, okCap), FHE.and(okDaily, okBal));
        ebool ok = FHE.and(hardOk, approved);

        euint64 want = FHE.select(ok, amount, FHE.asEuint64(0));
        FHE.allowTransient(want, address(token));
        euint64 sent = token.confidentialTransfer(payee, want);

        m.balance = FHE.sub(m.balance, sent);
        m.spentToday = FHE.add(m.spentToday, sent);
        pd.spent = FHE.add(payeePrev, sent);
        pd.dayIndex = m.dayIndex;

        // verdict: ALLOW if something moved; otherwise BLOCK if a hard limit failed; otherwise HOLD
        euint8 v = FHE.select(
            FHE.gt(sent, 0),
            FHE.asEuint8(uint8(Verdict.ALLOW)),
            FHE.select(hardOk, FHE.asEuint8(uint8(Verdict.HOLD)), FHE.asEuint8(uint8(Verdict.BLOCK)))
        );

        _grantPrincipalAndAuditor(m, m.balance);
        _grantPrincipalAndAuditor(m, m.spentToday);
        FHE.allowThis(pd.spent);
        FHE.allow(pd.spent, m.principal);
        if (m.auditor != address(0)) FHE.allow(pd.spent, m.auditor);
        FHE.allowThis(sent);
        FHE.allow(sent, m.principal);
        FHE.allow(sent, payee); // selective disclosure: the payee learns only what it received
        FHE.allow(sent, m.agent); // the agent learns whether its own request settled
        if (m.auditor != address(0)) FHE.allow(sent, m.auditor);
        FHE.allowThis(v);
        FHE.allow(v, m.principal);
        FHE.allow(v, m.agent);
        if (m.auditor != address(0)) FHE.allow(v, m.auditor);

        Receipt storage r = _receipts[requestId];
        r.requestId = requestId;
        r.agentId = agentId;
        r.agent = m.agent;
        r.payee = payee;
        r.requestDigest = digest;
        r.transferred = sent;
        r.verdict = v;
        r.timestamp = uint64(block.timestamp);
        r.nonce = uint64(req.nonce);
        _requestIds[agentId].push(requestId);

        emit PaymentDecided(
            requestId, agentId, payee, m.agent, FHE.toBytes32(sent), FHE.toBytes32(v), digest, req.nonce
        );
    }

    // ---------------------------------------------------------------- views

    struct MandateView {
        address principal;
        address agent;
        address auditor;
        string ai4Name;
        bytes32 perPaymentCapHandle;
        bytes32 dailyCapHandle;
        bytes32 approvalThresholdHandle;
        bytes32 spentTodayHandle;
        bytes32 balanceHandle;
        uint64 dayIndex;
        uint64 expiry;
        bool revoked;
        bool exists;
    }

    function getMandate(bytes32 agentId) external view returns (MandateView memory v) {
        Mandate storage m = _mandates[agentId];
        v = MandateView({
            principal: m.principal,
            agent: m.agent,
            auditor: m.auditor,
            ai4Name: m.ai4Name,
            perPaymentCapHandle: FHE.toBytes32(m.perPaymentCap),
            dailyCapHandle: FHE.toBytes32(m.dailyCap),
            approvalThresholdHandle: FHE.toBytes32(m.approvalThreshold),
            spentTodayHandle: FHE.toBytes32(m.spentToday),
            balanceHandle: FHE.toBytes32(m.balance),
            dayIndex: m.dayIndex,
            expiry: m.expiry,
            revoked: m.revoked,
            exists: m.exists
        });
    }

    /// @notice Bound approval for a requestId: payee (public) and the encrypted maximum-amount handle.
    function getApproval(bytes32 agentId, bytes32 requestId)
        external
        view
        returns (address payee, bytes32 maxAmountHandle, bool granted)
    {
        RequestApproval storage a = _approvals[agentId][requestId];
        return (a.payee, FHE.toBytes32(a.maxAmount), a.granted);
    }

    function payeeSpentTodayHandle(bytes32 agentId, address payee) external view returns (bytes32) {
        PayeeDay storage pd = _payeeDay[agentId][payee];
        if (pd.dayIndex != uint64(block.timestamp / 1 days)) return bytes32(0);
        return FHE.toBytes32(pd.spent);
    }

    struct ReceiptView {
        bytes32 requestId;
        bytes32 agentId;
        address agent;
        address payee;
        bytes32 requestDigest;
        bytes32 transferredHandle;
        bytes32 verdictHandle;
        uint64 timestamp;
        uint64 nonce;
    }

    function getReceipt(bytes32 requestId) external view returns (ReceiptView memory v) {
        Receipt storage r = _receipts[requestId];
        if (r.timestamp == 0) revert UnknownReceipt(requestId);
        v = ReceiptView({
            requestId: r.requestId,
            agentId: r.agentId,
            agent: r.agent,
            payee: r.payee,
            requestDigest: r.requestDigest,
            transferredHandle: FHE.toBytes32(r.transferred),
            verdictHandle: FHE.toBytes32(r.verdict),
            timestamp: r.timestamp,
            nonce: r.nonce
        });
    }

    function requestIds(bytes32 agentId) external view returns (bytes32[] memory) {
        return _requestIds[agentId];
    }
}
