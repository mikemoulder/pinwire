// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {PinnedPay} from "../src/PinnedPay.sol";
import {Vm, MockUSDC} from "./Mocks.sol";

/// @dev Drives PinnedPay through random sequences of every action the three parties can
///      take (admin pins and payee changes, guardian freezes and cancels, buyer payments,
///      the clock) and records what a correct contract must have done, for the invariants.
contract Handler {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    PinnedPay public pp;
    MockUSDC public usdc;
    address public admin;
    address public guardian;
    address public buyer = address(0xB0B);
    address[3] public payees = [address(0xE5C), address(0xBAD), address(0xC0FFEE)];
    string public constant FILE = "INV-1";

    uint256 public minted;
    uint256 public totalPaid;
    uint256 public earlyPayeeSwitches; // payee changed before its cooldown elapsed
    uint256 public paidWhileFrozenOrPending;

    address lastPayee;
    uint64 queuedAt;
    bool queued;

    constructor(PinnedPay pp_, MockUSDC usdc_, address admin_, address guardian_) {
        pp = pp_;
        usdc = usdc_;
        admin = admin_;
        guardian = guardian_;
        usdc.mint(buyer, 10_000_000e6);
        minted = 10_000_000e6;
        vm.prank(buyer);
        usdc.approve(address(pp), type(uint256).max);
    }

    function _state() internal view returns (PinnedPay.Pin memory a, PinnedPay.Pending memory q) {
        return pp.getPin(FILE);
    }

    function _observePayee() internal {
        (PinnedPay.Pin memory a,) = _state();
        if (!a.exists) return;
        if (lastPayee != address(0) && a.payTo != lastPayee) {
            if (!queued || block.timestamp < queuedAt + pp.cooldown()) earlyPayeeSwitches++;
            queued = false;
        }
        lastPayee = a.payTo;
    }

    function pin(uint256 seed, uint256 amount) external {
        (PinnedPay.Pin memory a, PinnedPay.Pending memory q) = _state();
        if (a.closed) return;
        address to = payees[seed % 3];
        amount = a.paid + (amount % 1_000_000e6) + 1;
        bytes32 h = keccak256(abi.encode(seed));
        vm.prank(admin);
        pp.pin(FILE, h, "blob", uint64(seed), to, amount);
        (PinnedPay.Pin memory b, PinnedPay.Pending memory r) = _state();
        if (r.exists && (!q.exists || r.effectiveAt != q.effectiveAt)) {
            queued = true;
            queuedAt = uint64(block.timestamp);
        }
        if (!r.exists) queued = false;
        b; // the active pin is checked by _observePayee
        _observePayee();
    }

    function pay(uint256 amount) external {
        (PinnedPay.Pin memory a, PinnedPay.Pending memory q) = _state();
        if (!a.exists || a.closed || a.amount == a.paid) return;
        amount = 1 + (amount % (a.amount - a.paid));
        uint256 before = usdc.balanceOf(a.payTo);
        vm.prank(buyer);
        try pp.pay(FILE, a.docHash, a.payTo, amount) {
            if (a.frozen || q.exists) paidWhileFrozenOrPending++;
            totalPaid += amount;
            require(usdc.balanceOf(a.payTo) == before + amount, "payee credited exactly");
        } catch {}
        _observePayee();
    }

    function freeze() external {
        (PinnedPay.Pin memory a,) = _state();
        if (!a.exists) return;
        vm.prank(guardian);
        pp.freeze(FILE);
    }

    function unfreeze() external {
        (PinnedPay.Pin memory a,) = _state();
        if (!a.exists) return;
        vm.prank(guardian);
        pp.unfreeze(FILE);
    }

    function cancel(bool byGuardian) external {
        (, PinnedPay.Pending memory q) = _state();
        if (!q.exists) return;
        vm.prank(byGuardian ? guardian : admin);
        pp.cancelPending(FILE);
        queued = false;
    }

    function wait(uint256 secs) external {
        vm.warp(block.timestamp + (secs % 200));
        _observePayee();
    }
}

contract PinnedPayInvariantTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    Handler h;
    PinnedPay pp;
    MockUSDC usdc;

    function setUp() public {
        vm.warp(1000);
        usdc = new MockUSDC();
        address admin = address(0xA11CE);
        address guardian = address(0x6A2D);
        pp = new PinnedPay(address(usdc), admin, guardian, 60, "0xpub");
        h = new Handler(pp, usdc, admin, guardian);
    }

    /// forge reads this to fuzz only the handler.
    function targetContracts() public view returns (address[] memory t) {
        t = new address[](1);
        t[0] = address(h);
    }

    /// The contract never holds USDC: every payment passes straight through to the payee.
    function invariant_contractHoldsNothing() public view {
        require(usdc.balanceOf(address(pp)) == 0, "contract holds funds");
    }

    /// Money is conserved: what left the buyer is exactly what the payees received.
    function invariant_conservation() public view {
        uint256 payees = usdc.balanceOf(h.payees(0)) + usdc.balanceOf(h.payees(1)) + usdc.balanceOf(h.payees(2));
        require(usdc.balanceOf(h.buyer()) + payees == h.minted(), "USDC created or lost");
        require(payees == h.totalPaid(), "payees received exactly what was paid");
    }

    /// The pinned amount always covers what was paid; a file closes exactly when paid in full.
    function invariant_paidNeverExceedsAmount() public view {
        (PinnedPay.Pin memory a,) = pp.getPin(h.FILE());
        require(a.paid <= a.amount, "paid > amount");
        if (a.closed) require(a.paid == a.amount, "closed before paid in full");
    }

    /// The journal's Paid lines add up to exactly the USDC that moved, and nothing else.
    function invariant_journalMatchesMoney() public view {
        PinnedPay.Entry[] memory j = pp.journal(h.FILE());
        uint256 paid;
        uint64 last;
        for (uint256 i; i < j.length; i++) {
            if (j[i].kind == PinnedPay.Kind.Paid) paid += j[i].amount;
            require(j[i].at >= last, "journal out of order");
            last = j[i].at;
        }
        require(paid == h.totalPaid(), "journal and money disagree");
    }

    /// No payee change ever took effect before its cooldown.
    function invariant_noEarlyPayeeSwitch() public view {
        require(h.earlyPayeeSwitches() == 0, "payee switched early");
    }

    /// No payment ever went through while the file was frozen or a payee change was queued.
    function invariant_noPaymentWhileFrozenOrPending() public view {
        require(h.paidWhileFrozenOrPending() == 0, "paid while frozen or pending");
    }
}
