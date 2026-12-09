// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {PinnedPay} from "../src/PinnedPay.sol";
import {PinwireRegistry} from "../src/PinwireRegistry.sol";

// Minimal cheatcode surface, so the tests need no forge-std dependency.
interface Vm {
    function prank(address) external;
    function startPrank(address) external;
    function stopPrank() external;
    function warp(uint256) external;
    function expectRevert(bytes calldata) external;
    function expectRevert(bytes4) external;
}

contract MockUSDC {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 a) external { balanceOf[to] += a; }
    function approve(address s, uint256 a) external returns (bool) { allowance[msg.sender][s] = a; return true; }
    function transferFrom(address f, address t, uint256 a) external returns (bool) {
        require(allowance[f][msg.sender] >= a, "allowance");
        require(balanceOf[f] >= a, "balance");
        allowance[f][msg.sender] -= a;
        balanceOf[f] -= a;
        balanceOf[t] += a;
        return true;
    }
}

contract PinnedPayTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    MockUSDC usdc;
    PinnedPay pp;
    address admin = address(0xA11CE);
    address buyer = address(0xB0B);
    address escrow = address(0xE5C);
    address attacker = address(0xBAD);
    string constant FILE = "AT-2026-1182";
    bytes32 constant H1 = keccak256("rev1");
    bytes32 constant H2 = keccak256("rev2");
    uint256 constant AMT = 70_000e6;

    function setUp() public {
        usdc = new MockUSDC();
        pp = new PinnedPay(address(usdc), admin, 60, "0xpub");
        usdc.mint(buyer, 100_000e6);
        vm.prank(buyer);
        usdc.approve(address(pp), type(uint256).max);
    }

    function _eq(uint256 a, uint256 b, string memory m) internal pure { require(a == b, m); }

    function test_pinAndPay() public {
        vm.prank(admin);
        pp.pin(FILE, H1, "blob1", 0, escrow, AMT);
        vm.prank(buyer);
        pp.pay(FILE, H1, AMT);
        _eq(usdc.balanceOf(escrow), AMT, "escrow paid");
        _eq(usdc.balanceOf(buyer), 30_000e6, "buyer debited");
    }

    function test_onlyAdminCanPin() public {
        vm.prank(attacker);
        vm.expectRevert(PinnedPay.NotAdmin.selector);
        pp.pin(FILE, H1, "blob1", 0, attacker, AMT);
    }

    function test_wrongHashRejected() public {
        vm.prank(admin);
        pp.pin(FILE, H1, "blob1", 0, escrow, AMT);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(PinnedPay.HashMismatch.selector, H1, H2));
        pp.pay(FILE, H2, AMT);
    }

    function test_unknownFileRejected() public {
        vm.prank(buyer);
        vm.expectRevert(PinnedPay.UnknownFile.selector);
        pp.pay("NOPE", H1, 1);
    }

    function test_overpaymentRejected() public {
        vm.prank(admin);
        pp.pin(FILE, H1, "blob1", 0, escrow, AMT);
        vm.prank(buyer);
        pp.pay(FILE, H1, 40_000e6);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(PinnedPay.Overpayment.selector, 30_000e6));
        pp.pay(FILE, H1, 40_000e6);
    }

    function test_samePayeeRepinIsImmediate() public {
        vm.prank(admin);
        pp.pin(FILE, H1, "blob1", 0, escrow, AMT);
        vm.prank(admin);
        pp.pin(FILE, H2, "blob2", 1, escrow, 71_000e6);
        vm.prank(buyer);
        pp.pay(FILE, H2, 71_000e6);
        _eq(usdc.balanceOf(escrow), 71_000e6, "new amount");
    }

    function test_payeeChangeWaitsForCooldown() public {
        vm.warp(1000);
        vm.prank(admin);
        pp.pin(FILE, H1, "blob1", 0, escrow, AMT);
        vm.prank(admin);
        pp.pin(FILE, H2, "blob2", 1, attacker, AMT);

        (PinnedPay.Pin memory a, PinnedPay.Pending memory q) = pp.getPin(FILE);
        require(a.payTo == escrow, "old payee still active");
        require(q.exists && q.payTo == attacker && q.effectiveAt == 1060, "pending visible");

        // paying during the cooldown is blocked, with either hash
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(PinnedPay.PayeeChangePending.selector, uint64(1060)));
        pp.pay(FILE, H1, AMT);

        vm.warp(1061);
        (a, q) = pp.getPin(FILE);
        require(a.payTo == attacker && !q.exists, "promoted after cooldown");
        vm.prank(buyer);
        pp.pay(FILE, H2, AMT);
        _eq(usdc.balanceOf(attacker), AMT, "paid new payee after cooldown");
    }

    function test_cancelPending() public {
        vm.prank(admin);
        pp.pin(FILE, H1, "blob1", 0, escrow, AMT);
        vm.prank(admin);
        pp.pin(FILE, H2, "blob2", 1, attacker, AMT);
        vm.prank(admin);
        pp.cancelPending(FILE);
        vm.prank(buyer);
        pp.pay(FILE, H1, AMT);
        _eq(usdc.balanceOf(escrow), AMT, "original payee kept");
    }

    function test_registry() public {
        PinwireRegistry r = new PinwireRegistry();
        vm.prank(admin);
        r.register("acme-title", "acme-title-x", "0xpub", address(pp));
        PinwireRegistry.Company memory c = r.getCompany("acme-title");
        require(c.admin == admin && !c.verified, "registered unverified");

        vm.prank(attacker);
        vm.expectRevert(PinwireRegistry.SlugTaken.selector);
        r.register("acme-title", "x", "0xevil", attacker);

        r.setVerified("acme-title", true); // this contract is the operator
        require(r.getCompany("acme-title").verified, "verified");

        vm.prank(attacker);
        vm.expectRevert(PinwireRegistry.NotOperator.selector);
        r.setVerified("acme-title", false);

        // changing links drops verification
        vm.prank(admin);
        r.update("acme-title", "acme-title-x", "0xpub2", address(pp));
        require(!r.getCompany("acme-title").verified, "re-verify after update");
    }
}
