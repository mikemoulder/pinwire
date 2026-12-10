// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @dev The slice of Circle's FiatToken v2 (USDC on Arc) that PinnedPay uses.
interface IUSDC {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    /// EIP-3009: moves `value` from `from` to msg.sender, which must equal `to`.
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

/// @title PinnedPay
/// @notice One per company. The company pins the fingerprint (sha256) of each closing's
///         payment instructions, whose full text lives on Walrus via Morse. Buyers can only
///         pay the payee in the currently pinned instructions, and only by quoting the same
///         fingerprint and payee they verified off-chain.
///
///         Keys and what each can do:
///         - admin (the escrow officer): pins instructions. A new payee waits out `cooldown`,
///           in public, before money can reach it. Handing admin to another key waits too.
///         - guardian (the owner's cold key): freezes a file, cancels a queued payee change,
///           vetoes an admin hand-over. It can never pin or move money, so a stolen guardian
///           key can delay a closing but not redirect it.
///         A stolen admin key alone therefore cannot redirect a payment before the company,
///         and every buyer following the file, sees it coming.
contract PinnedPay {
    struct Pin {
        bytes32 docHash;      // sha256 of the canonical instructions JSON stored on Walrus
        string blobId;        // Walrus blob id of that JSON
        uint64 revision;      // Morse revision index the hash belongs to
        address payTo;
        uint256 amount;       // USDC, 6 decimals
        uint256 paid;         // USDC already paid against this file
        uint64 pinnedAt;
        bool exists;
        bool frozen;          // set by the guardian (or admin); only the guardian lifts it
        bool closed;          // paid in full: the instructions can never change again
    }

    /// An EIP-3009 ReceiveWithAuthorization signed by the buyer, minus what PinnedPay fills in
    /// itself (to = this contract, value = amount, nonce = paymentNonce(...)).
    struct Authorization {
        address from;
        uint256 validAfter;
        uint256 validBefore;
        bytes32 salt;
        uint8 v;
        bytes32 r;
        bytes32 s;
    }

    struct Pending {
        bytes32 docHash;
        string blobId;
        uint64 revision;
        address payTo;
        uint256 amount;
        uint64 effectiveAt;
        bool exists;
    }

    /// One line of a file's on-chain journal. The journal is the audit trail a buyer's
    /// browser reads in a single call: Arc RPCs cap log queries at under 10k blocks
    /// (about 83 minutes), so rebuilding a week of history from logs would take ~120 calls.
    enum Kind { Pinned, ChangeQueued, ChangeCancelled, ChangePromoted, Paid, Frozen, Unfrozen, Closed }

    struct Entry {
        Kind kind;
        uint64 at;            // block timestamp
        uint64 revision;      // Morse revision the entry refers to (0 when not applicable)
        address actor;        // who did it: admin, guardian, payer, or anyone for promotions
        address payTo;
        bytes32 docHash;
        uint256 amount;       // pinned amount, or the amount paid for Paid entries
    }

    IUSDC public immutable usdc;
    uint64 public immutable cooldown;
    address public admin;
    address public guardian;
    address public pendingAdmin;
    uint64 public adminEffectiveAt;
    string public morsePublication;

    mapping(bytes32 => Pin) private pins;
    mapping(bytes32 => Pending) private pendings;
    mapping(bytes32 => Entry[]) private journals;

    event Pinned(bytes32 indexed fileKey, string fileNo, bytes32 docHash, string blobId, uint64 revision, address payTo, uint256 amount);
    event PayeeChangeQueued(bytes32 indexed fileKey, string fileNo, bytes32 docHash, string blobId, uint64 revision, address oldPayTo, address newPayTo, uint64 effectiveAt);
    event PayeeChangeCancelled(bytes32 indexed fileKey, string fileNo, address by);
    event Paid(bytes32 indexed fileKey, string fileNo, address indexed payer, address payTo, uint256 amount, bytes32 docHash, uint64 revision, bytes32 authNonce);
    event FileClosed(bytes32 indexed fileKey, string fileNo, uint256 total);
    event FileFrozen(bytes32 indexed fileKey, string fileNo, address by);
    event FileUnfrozen(bytes32 indexed fileKey, string fileNo);
    event AdminTransferQueued(address from, address to, uint64 effectiveAt);
    event AdminTransferCancelled(address to, address by);
    event AdminTransferred(address from, address to);
    event GuardianChanged(address from, address to);

    error NotAdmin();
    error NotGuardian();
    error NotAuthorized();
    error UnknownFile();
    error NothingPending();
    error HashMismatch(bytes32 expected, bytes32 given);
    error PayeeMismatch(address expected, address given);
    error PayeeChangePending(uint64 effectiveAt);
    error FileIsFrozen();
    error FileIsClosed();
    error AmountBelowPaid(uint256 paid);
    error Overpayment(uint256 remaining);
    error ZeroAmount();
    error ZeroAddress();
    error SameKey();
    error TooEarly(uint64 effectiveAt);
    error TransferFailed();

    constructor(address usdc_, address admin_, address guardian_, uint64 cooldown_, string memory morsePublication_) {
        if (usdc_ == address(0) || admin_ == address(0) || guardian_ == address(0)) revert ZeroAddress();
        if (admin_ == guardian_) revert SameKey();
        usdc = IUSDC(usdc_);
        admin = admin_;
        guardian = guardian_;
        cooldown = cooldown_;
        morsePublication = morsePublication_;
    }

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    modifier onlyGuardian() {
        if (msg.sender != guardian) revert NotGuardian();
        _;
    }

    function fileKey(string memory fileNo) public pure returns (bytes32) {
        return keccak256(bytes(fileNo));
    }

    /// @notice The EIP-3009 nonce a buyer signs to pay `fileNo`. It commits to this chain,
    ///         this contract, the file, the document fingerprint and the payee, so the one
    ///         signature is only valid for exactly the instructions the buyer verified.
    function paymentNonce(string calldata fileNo, bytes32 docHash, address payTo, bytes32 salt) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), fileKey(fileNo), docHash, payTo, salt));
    }

    // ── pinning ─────────────────────────────────────────────────────────────

    /// @notice Pin (or re-pin) a closing's instructions.
    ///         Same payee: takes effect immediately (e.g. corrected amount or date) and drops
    ///         any queued payee change. New payee: queued behind the cooldown, in public.
    function pin(string calldata fileNo, bytes32 docHash, string calldata blobId, uint64 revision, address payTo, uint256 amount)
        external
        onlyAdmin
    {
        if (payTo == address(0)) revert ZeroAddress();
        bytes32 k = fileKey(fileNo);
        _promote(k, fileNo);
        Pin storage p = pins[k];
        if (p.closed) revert FileIsClosed();
        if (amount < p.paid) revert AmountBelowPaid(p.paid);

        if (!p.exists || p.payTo == payTo) {
            p.docHash = docHash;
            p.blobId = blobId;
            p.revision = revision;
            p.payTo = payTo;
            p.amount = amount;
            p.pinnedAt = uint64(block.timestamp);
            p.exists = true;
            if (pendings[k].exists) {
                Pending storage c = pendings[k];
                _log(k, Kind.ChangeCancelled, c.revision, c.payTo, c.docHash, c.amount);
                delete pendings[k];
                emit PayeeChangeCancelled(k, fileNo, msg.sender);
            }
            _log(k, Kind.Pinned, revision, payTo, docHash, amount);
            emit Pinned(k, fileNo, docHash, blobId, revision, payTo, amount);
            _closeIfPaid(k, fileNo, p);
        } else {
            uint64 eff = uint64(block.timestamp) + cooldown;
            pendings[k] = Pending(docHash, blobId, revision, payTo, amount, eff, true);
            _log(k, Kind.ChangeQueued, revision, payTo, docHash, amount);
            emit PayeeChangeQueued(k, fileNo, docHash, blobId, revision, p.payTo, payTo, eff);
        }
    }

    /// @notice Drop a queued payee change. The guardian can do this too, so a stolen admin
    ///         key cannot keep a change alive against the owner.
    function cancelPending(string calldata fileNo) external {
        if (msg.sender != admin && msg.sender != guardian) revert NotAuthorized();
        bytes32 k = fileKey(fileNo);
        if (!pendings[k].exists) revert NothingPending();
        Pending storage c = pendings[k];
        _log(k, Kind.ChangeCancelled, c.revision, c.payTo, c.docHash, c.amount);
        delete pendings[k];
        emit PayeeChangeCancelled(k, fileNo, msg.sender);
    }

    /// @notice Anyone may promote a matured payee change (also happens lazily on pay/pin).
    function promote(string calldata fileNo) external {
        _promote(fileKey(fileNo), fileNo);
    }

    // ── guardian controls ───────────────────────────────────────────────────

    function freeze(string calldata fileNo) external {
        if (msg.sender != admin && msg.sender != guardian) revert NotAuthorized();
        bytes32 k = fileKey(fileNo);
        if (!pins[k].exists) revert UnknownFile();
        pins[k].frozen = true;
        _log(k, Kind.Frozen, 0, address(0), bytes32(0), 0);
        emit FileFrozen(k, fileNo, msg.sender);
    }

    function unfreeze(string calldata fileNo) external onlyGuardian {
        bytes32 k = fileKey(fileNo);
        if (!pins[k].exists) revert UnknownFile();
        pins[k].frozen = false;
        _log(k, Kind.Unfrozen, 0, address(0), bytes32(0), 0);
        emit FileUnfrozen(k, fileNo);
    }

    function setGuardian(address to) external onlyGuardian {
        if (to == address(0)) revert ZeroAddress();
        if (to == admin) revert SameKey();
        emit GuardianChanged(guardian, to);
        guardian = to;
    }

    // ── admin hand-over, behind the same cooldown ───────────────────────────

    function proposeAdmin(address to) external onlyAdmin {
        if (to == address(0)) revert ZeroAddress();
        if (to == guardian) revert SameKey();
        pendingAdmin = to;
        adminEffectiveAt = uint64(block.timestamp) + cooldown;
        emit AdminTransferQueued(admin, to, adminEffectiveAt);
    }

    function cancelAdminTransfer() external {
        if (msg.sender != admin && msg.sender != guardian) revert NotAuthorized();
        if (pendingAdmin == address(0)) revert NothingPending();
        emit AdminTransferCancelled(pendingAdmin, msg.sender);
        pendingAdmin = address(0);
        adminEffectiveAt = 0;
    }

    function acceptAdmin() external {
        if (pendingAdmin == address(0) || msg.sender != pendingAdmin) revert NotAuthorized();
        if (block.timestamp < adminEffectiveAt) revert TooEarly(adminEffectiveAt);
        emit AdminTransferred(admin, pendingAdmin);
        admin = pendingAdmin;
        pendingAdmin = address(0);
        adminEffectiveAt = 0;
    }

    // ── paying ──────────────────────────────────────────────────────────────

    /// @notice Pay with a prior USDC approval. The caller quotes the fingerprint and payee it
    ///         verified against Walrus; anything stale or forged is rejected.
    function pay(string calldata fileNo, bytes32 docHash, address payTo, uint256 amount) external {
        (bytes32 k, Pin storage p) = _admit(fileNo, docHash, payTo, amount);
        _logAs(k, Kind.Paid, msg.sender, p.revision, p.payTo, docHash, amount);
        if (!usdc.transferFrom(msg.sender, p.payTo, amount)) revert TransferFailed();
        emit Paid(k, fileNo, msg.sender, p.payTo, amount, docHash, p.revision, bytes32(0));
        _closeIfPaid(k, fileNo, p);
    }

    /// @notice Pay with one EIP-3009 signature from `from`, submitted by anyone (the buyer, or
    ///         the title company as a relayer). The signed nonce is `paymentNonce(...)`, so the
    ///         USDC contract itself rejects the signature unless the pin still holds the same
    ///         document and payee the buyer signed for.
    function payWithAuthorization(string calldata fileNo, bytes32 docHash, address payTo, uint256 amount, Authorization calldata auth)
        external
    {
        (bytes32 k, Pin storage p) = _admit(fileNo, docHash, payTo, amount);
        bytes32 nonce = keccak256(abi.encode(block.chainid, address(this), k, docHash, payTo, auth.salt));
        _logAs(k, Kind.Paid, auth.from, p.revision, payTo, docHash, amount);
        usdc.receiveWithAuthorization(auth.from, address(this), amount, auth.validAfter, auth.validBefore, nonce, auth.v, auth.r, auth.s);
        if (!usdc.transfer(payTo, amount)) revert TransferFailed();
        emit Paid(k, fileNo, auth.from, payTo, amount, docHash, p.revision, nonce);
        _closeIfPaid(k, fileNo, p);
    }

    // ── views ───────────────────────────────────────────────────────────────

    /// @return active the pin a payment would use right now (a matured pending change counts)
    /// @return pending a payee change still inside its cooldown (exists == false if none)
    function getPin(string calldata fileNo) external view returns (Pin memory active, Pending memory pending) {
        bytes32 k = fileKey(fileNo);
        active = pins[k];
        pending = pendings[k];
        if (pending.exists && pending.effectiveAt <= block.timestamp) {
            active.docHash = pending.docHash;
            active.blobId = pending.blobId;
            active.revision = pending.revision;
            active.payTo = pending.payTo;
            active.amount = pending.amount;
            active.pinnedAt = pending.effectiveAt;
            active.exists = true;
            delete pending;
        }
    }

    /// The file's whole history, oldest first. Promotions are recorded when they happen on
    /// chain (lazily, on the next pin, pay or promote call), at the time of that call.
    function journal(string calldata fileNo) external view returns (Entry[] memory) {
        return journals[fileKey(fileNo)];
    }

    function journalLength(string calldata fileNo) external view returns (uint256) {
        return journals[fileKey(fileNo)].length;
    }

    // ── internals ───────────────────────────────────────────────────────────

    function _log(bytes32 k, Kind kind, uint64 revision, address payTo, bytes32 docHash, uint256 amount) internal {
        _logAs(k, kind, msg.sender, revision, payTo, docHash, amount);
    }

    function _logAs(bytes32 k, Kind kind, address actor, uint64 revision, address payTo, bytes32 docHash, uint256 amount) internal {
        journals[k].push(Entry(kind, uint64(block.timestamp), revision, actor, payTo, docHash, amount));
    }


    /// Every rule a payment must pass, in one place. Accounting happens here, before any
    /// external call, so a reverting transfer unwinds it.
    function _admit(string calldata fileNo, bytes32 docHash, address payTo, uint256 amount)
        internal
        returns (bytes32 k, Pin storage p)
    {
        if (amount == 0) revert ZeroAmount();
        k = fileKey(fileNo);
        _promote(k, fileNo);
        p = pins[k];
        if (!p.exists) revert UnknownFile();
        if (p.closed) revert FileIsClosed();
        if (p.frozen) revert FileIsFrozen();
        Pending storage q = pendings[k];
        if (q.exists) revert PayeeChangePending(q.effectiveAt);
        if (p.docHash != docHash) revert HashMismatch(p.docHash, docHash);
        if (p.payTo != payTo) revert PayeeMismatch(p.payTo, payTo);
        uint256 remaining = p.amount - p.paid;
        if (amount > remaining) revert Overpayment(remaining);
        p.paid += amount;
    }

    function _closeIfPaid(bytes32 k, string calldata fileNo, Pin storage p) internal {
        if (!p.closed && p.amount > 0 && p.paid == p.amount) {
            p.closed = true;
            if (pendings[k].exists) delete pendings[k];
            _log(k, Kind.Closed, p.revision, p.payTo, p.docHash, p.paid);
            emit FileClosed(k, fileNo, p.paid);
        }
    }

    function _promote(bytes32 k, string memory fileNo) internal {
        Pending storage q = pendings[k];
        if (q.exists && q.effectiveAt <= block.timestamp) {
            Pin storage p = pins[k];
            p.docHash = q.docHash;
            p.blobId = q.blobId;
            p.revision = q.revision;
            p.payTo = q.payTo;
            p.amount = q.amount;
            p.pinnedAt = q.effectiveAt;
            p.exists = true;
            _logAs(k, Kind.ChangePromoted, msg.sender, q.revision, q.payTo, q.docHash, q.amount);
            emit Pinned(k, fileNo, q.docHash, q.blobId, q.revision, q.payTo, q.amount);
            delete pendings[k];
        }
    }
}
