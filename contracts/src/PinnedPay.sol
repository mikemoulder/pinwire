// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

interface IERC20 {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title PinnedPay
/// @notice One per company. The company pins the fingerprint (sha256) of each closing's
///         payment instructions, whose full text lives on Walrus via Morse. Buyers can only
///         pay to the payee in the currently pinned instructions, and only by quoting the
///         same fingerprint they verified off-chain. A change of payee waits out a cooldown.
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

    IERC20 public immutable usdc;
    uint64 public immutable cooldown;
    address public admin;
    string public morsePublication;

    mapping(bytes32 => Pin) private pins;
    mapping(bytes32 => Pending) private pendings;

    event Pinned(bytes32 indexed fileKey, string fileNo, bytes32 docHash, string blobId, uint64 revision, address payTo, uint256 amount);
    event PayeeChangeQueued(bytes32 indexed fileKey, string fileNo, bytes32 docHash, string blobId, uint64 revision, address oldPayTo, address newPayTo, uint64 effectiveAt);
    event PayeeChangeCancelled(bytes32 indexed fileKey, string fileNo);
    event Paid(bytes32 indexed fileKey, string fileNo, address indexed payer, address payTo, uint256 amount, bytes32 docHash, uint64 revision);
    event AdminTransferred(address from, address to);

    error NotAdmin();
    error UnknownFile();
    error HashMismatch(bytes32 expected, bytes32 given);
    error PayeeChangePending(uint64 effectiveAt);
    error Overpayment(uint256 remaining);
    error ZeroAmount();
    error ZeroAddress();
    error TransferFailed();

    constructor(address usdc_, address admin_, uint64 cooldown_, string memory morsePublication_) {
        if (usdc_ == address(0) || admin_ == address(0)) revert ZeroAddress();
        usdc = IERC20(usdc_);
        admin = admin_;
        cooldown = cooldown_;
        morsePublication = morsePublication_;
    }

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    function fileKey(string memory fileNo) public pure returns (bytes32) {
        return keccak256(bytes(fileNo));
    }

    /// @notice Pin (or re-pin) a closing's instructions.
    ///         Same payee: takes effect immediately (e.g. corrected amount or date).
    ///         New payee: queued behind the cooldown, visible to everyone meanwhile.
    function pin(string calldata fileNo, bytes32 docHash, string calldata blobId, uint64 revision, address payTo, uint256 amount)
        external
        onlyAdmin
    {
        if (payTo == address(0)) revert ZeroAddress();
        bytes32 k = fileKey(fileNo);
        _promote(k, fileNo);
        Pin storage p = pins[k];

        if (!p.exists || p.payTo == payTo) {
            p.docHash = docHash;
            p.blobId = blobId;
            p.revision = revision;
            p.payTo = payTo;
            p.amount = amount;
            p.pinnedAt = uint64(block.timestamp);
            p.exists = true;
            // a same-payee re-pin supersedes any queued payee change
            if (pendings[k].exists) {
                delete pendings[k];
                emit PayeeChangeCancelled(k, fileNo);
            }
            emit Pinned(k, fileNo, docHash, blobId, revision, payTo, amount);
        } else {
            uint64 eff = uint64(block.timestamp) + cooldown;
            pendings[k] = Pending(docHash, blobId, revision, payTo, amount, eff, true);
            emit PayeeChangeQueued(k, fileNo, docHash, blobId, revision, p.payTo, payTo, eff);
        }
    }

    function cancelPending(string calldata fileNo) external onlyAdmin {
        bytes32 k = fileKey(fileNo);
        if (!pendings[k].exists) revert UnknownFile();
        delete pendings[k];
        emit PayeeChangeCancelled(k, fileNo);
    }

    /// @notice Anyone may promote a matured payee change (also happens lazily on pay/pin).
    function promote(string calldata fileNo) external {
        _promote(fileKey(fileNo), fileNo);
    }

    /// @notice Pay USDC against a closing. The caller must quote the fingerprint it verified
    ///         against Walrus; a stale or forged document is rejected.
    function pay(string calldata fileNo, bytes32 docHash, uint256 amount) external {
        if (amount == 0) revert ZeroAmount();
        bytes32 k = fileKey(fileNo);
        _promote(k, fileNo);
        Pin storage p = pins[k];
        if (!p.exists) revert UnknownFile();
        Pending storage q = pendings[k];
        if (q.exists) revert PayeeChangePending(q.effectiveAt);
        if (p.docHash != docHash) revert HashMismatch(p.docHash, docHash);
        uint256 remaining = p.amount - p.paid;
        if (amount > remaining) revert Overpayment(remaining);
        p.paid += amount;
        if (!usdc.transferFrom(msg.sender, p.payTo, amount)) revert TransferFailed();
        emit Paid(k, fileNo, msg.sender, p.payTo, amount, docHash, p.revision);
    }

    function transferAdmin(address to) external onlyAdmin {
        if (to == address(0)) revert ZeroAddress();
        emit AdminTransferred(admin, to);
        admin = to;
    }

    // ── views ────────────────────────────────────────────────────────────────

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
            emit Pinned(k, fileNo, q.docHash, q.blobId, q.revision, q.payTo, q.amount);
            delete pendings[k];
        }
    }
}
