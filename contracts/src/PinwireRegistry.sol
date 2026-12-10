// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/// @title PinwireRegistry
/// @notice Maps a company slug (e.g. "brindlemoor") to its Arc admin key, its PinnedPay
///         contract and its Morse publication on Sui/Walrus. Buyers resolve companies
///         here, never from anything inside an email.
contract PinwireRegistry {
    struct Company {
        address admin;            // company's Arc key; the only one who can update the entry
        address payContract;      // the company's PinnedPay contract
        string morsePublication;  // Morse publication object id on Sui
        string morseSlug;         // Morse publication slug (human readable)
        bool verified;            // set by the operator after an off-chain identity check
        uint64 registeredAt;
    }

    address public operator;
    mapping(bytes32 => Company) private companies;
    string[] private slugs;

    event CompanyRegistered(bytes32 indexed slugHash, string slug, address admin, address payContract, string morsePublication);
    event CompanyUpdated(bytes32 indexed slugHash, address payContract, string morsePublication);
    event CompanyVerified(bytes32 indexed slugHash, bool verified);
    event OperatorTransferred(address from, address to);

    error SlugTaken();
    error UnknownCompany();
    error NotAdmin();
    error NotOperator();
    error EmptySlug();

    constructor() {
        operator = msg.sender;
    }

    modifier onlyOperator() {
        if (msg.sender != operator) revert NotOperator();
        _;
    }

    function register(string calldata slug, string calldata morseSlug, string calldata morsePublication, address payContract)
        external
    {
        if (bytes(slug).length == 0) revert EmptySlug();
        bytes32 h = keccak256(bytes(slug));
        if (companies[h].admin != address(0)) revert SlugTaken();
        companies[h] = Company({
            admin: msg.sender,
            payContract: payContract,
            morsePublication: morsePublication,
            morseSlug: morseSlug,
            verified: false,
            registeredAt: uint64(block.timestamp)
        });
        slugs.push(slug);
        emit CompanyRegistered(h, slug, msg.sender, payContract, morsePublication);
    }

    /// @notice Updating links clears the verified flag: a changed identity must be re-checked.
    function update(string calldata slug, string calldata morseSlug, string calldata morsePublication, address payContract)
        external
    {
        bytes32 h = keccak256(bytes(slug));
        Company storage c = companies[h];
        if (c.admin == address(0)) revert UnknownCompany();
        if (c.admin != msg.sender) revert NotAdmin();
        c.payContract = payContract;
        c.morsePublication = morsePublication;
        c.morseSlug = morseSlug;
        if (c.verified) {
            c.verified = false;
            emit CompanyVerified(h, false);
        }
        emit CompanyUpdated(h, payContract, morsePublication);
    }

    function setVerified(string calldata slug, bool verified) external onlyOperator {
        bytes32 h = keccak256(bytes(slug));
        if (companies[h].admin == address(0)) revert UnknownCompany();
        companies[h].verified = verified;
        emit CompanyVerified(h, verified);
    }

    function transferOperator(address to) external onlyOperator {
        emit OperatorTransferred(operator, to);
        operator = to;
    }

    function getCompany(string calldata slug) external view returns (Company memory) {
        Company memory c = companies[keccak256(bytes(slug))];
        if (c.admin == address(0)) revert UnknownCompany();
        return c;
    }

    function companyCount() external view returns (uint256) {
        return slugs.length;
    }

    function slugAt(uint256 i) external view returns (string memory) {
        return slugs[i];
    }
}
