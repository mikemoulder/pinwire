// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {PinnedPay} from "../src/PinnedPay.sol";
import {PinwireRegistry} from "../src/PinwireRegistry.sol";
import {Vm, MockUSDC} from "./Mocks.sol";

contract PinnedPayTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    MockUSDC usdc;
    PinnedPay pp;
    address admin = address(0xA11CE);
    address guardian = address(0x6A2D);
    uint256 constant BUYER_KEY = 0xB0B5;
    address buyer;
    address escrow = address(0xE5C);
    address attacker = address(0xBAD);
    address relayer = address(0x2E1A);
    string constant FILE = "BT-2026-1182";
    bytes32 constant H1 = keccak256("rev1");
    bytes32 constant H2 = keccak256("rev2");
    uint256 constant AMT = 70_000e6;
    uint64 constant COOLDOWN = 60;

    function setUp() public {
        vm.warp(1000);
        buyer = vm.addr(BUYER_KEY);
        usdc = new MockUSDC();
        pp = new PinnedPay(address(usdc), admin, guardian, COOLDOWN, "0xpub");
        usdc.mint(buyer, 100_000e6);
        vm.prank(buyer);
        usdc.approve(address(pp), type(uint256).max);
    }

    function _eq(uint256 a, uint256 b, string memory m) internal pure { require(a == b, m); }

    function _pin(bytes32 h, address to, uint256 amt) internal {
        vm.prank(admin);
        pp.pin(FILE, h, "blob", 0, to, amt);
    }

    /// The buyer's one signature, made for (file, docHash, payTo) as Verify would.
    function _sign(bytes32 docHash, address payTo, uint256 amount, bytes32 salt)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        bytes32 nonce = pp.paymentNonce(FILE, docHash, payTo, salt);
        bytes32 digest = usdc.digestFor(buyer, address(pp), amount, 0, block.timestamp + 1 hours, nonce);
        return vm.sign(BUYER_KEY, digest);
    }

    function _payAuth(bytes32 docHash, address payTo, uint256 amount, bytes32 salt, uint8 v, bytes32 r, bytes32 s) internal {
        vm.prank(relayer);
        pp.payWithAuthorization(FILE, docHash, payTo, amount, PinnedPay.Authorization(buyer, 0, block.timestamp + 1 hours, salt, v, r, s));
    }

    // ── paying with an approval ─────────────────────────────────────────────

    function test_pinAndPay() public {
        _pin(H1, escrow, AMT);
        vm.prank(buyer);
        pp.pay(FILE, H1, escrow, AMT);
        _eq(usdc.balanceOf(escrow), AMT, "escrow paid");
        _eq(usdc.balanceOf(buyer), 30_000e6, "buyer debited");
    }

    function test_onlyAdminCanPin() public {
        vm.prank(attacker);
        vm.expectRevert(PinnedPay.NotAdmin.selector);
        pp.pin(FILE, H1, "blob1", 0, attacker, AMT);
    }

    function test_wrongHashRejected() public {
        _pin(H1, escrow, AMT);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(PinnedPay.HashMismatch.selector, H1, H2));
        pp.pay(FILE, H2, escrow, AMT);
    }

    function test_wrongPayeeRejected() public {
        _pin(H1, escrow, AMT);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(PinnedPay.PayeeMismatch.selector, escrow, attacker));
        pp.pay(FILE, H1, attacker, AMT);
    }

    function test_unknownFileRejected() public {
        vm.prank(buyer);
        vm.expectRevert(PinnedPay.UnknownFile.selector);
        pp.pay("NOPE", H1, escrow, 1);
    }

    function test_overpaymentRejected() public {
        _pin(H1, escrow, AMT);
        vm.prank(buyer);
        pp.pay(FILE, H1, escrow, 40_000e6);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(PinnedPay.Overpayment.selector, 30_000e6));
        pp.pay(FILE, H1, escrow, 40_000e6);
    }

    function test_samePayeeRepinIsImmediate() public {
        _pin(H1, escrow, AMT);
        vm.prank(admin);
        pp.pin(FILE, H2, "blob2", 1, escrow, 71_000e6);
        vm.prank(buyer);
        pp.pay(FILE, H2, escrow, 71_000e6);
        _eq(usdc.balanceOf(escrow), 71_000e6, "new amount");
    }

    function test_amountCannotDropBelowPaid() public {
        _pin(H1, escrow, AMT);
        vm.prank(buyer);
        pp.pay(FILE, H1, escrow, 50_000e6);
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(PinnedPay.AmountBelowPaid.selector, 50_000e6));
        pp.pin(FILE, H2, "blob2", 1, escrow, 49_000e6);
    }

    // ── payee changes ───────────────────────────────────────────────────────

    function test_payeeChangeWaitsForCooldown() public {
        _pin(H1, escrow, AMT);
        vm.prank(admin);
        pp.pin(FILE, H2, "blob2", 1, attacker, AMT);

        (PinnedPay.Pin memory a, PinnedPay.Pending memory q) = pp.getPin(FILE);
        require(a.payTo == escrow, "old payee still active");
        require(q.exists && q.payTo == attacker && q.effectiveAt == 1060, "pending visible");

        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(PinnedPay.PayeeChangePending.selector, uint64(1060)));
        pp.pay(FILE, H1, escrow, AMT);

        vm.warp(1061);
        (a, q) = pp.getPin(FILE);
        require(a.payTo == attacker && !q.exists, "promoted after cooldown");
        vm.prank(buyer);
        pp.pay(FILE, H2, attacker, AMT);
        _eq(usdc.balanceOf(attacker), AMT, "paid new payee after cooldown");
    }

    function test_adminCancelsPending() public {
        _pin(H1, escrow, AMT);
        vm.prank(admin);
        pp.pin(FILE, H2, "blob2", 1, attacker, AMT);
        vm.prank(admin);
        pp.cancelPending(FILE);
        vm.prank(buyer);
        pp.pay(FILE, H1, escrow, AMT);
        _eq(usdc.balanceOf(escrow), AMT, "original payee kept");
    }

    /// A thief with the admin key queues a new payee; the owner's guardian key kills it.
    function test_guardianCancelsStolenKeyPayeeChange() public {
        _pin(H1, escrow, AMT);
        vm.prank(admin); // the stolen key
        pp.pin(FILE, H2, "blob2", 1, attacker, AMT);
        vm.prank(guardian);
        pp.cancelPending(FILE);
        vm.warp(block.timestamp + 1 days);
        (PinnedPay.Pin memory a,) = pp.getPin(FILE);
        require(a.payTo == escrow, "guardian kept the payee");
    }

    function test_strangerCannotCancel() public {
        _pin(H1, escrow, AMT);
        vm.prank(admin);
        pp.pin(FILE, H2, "blob2", 1, attacker, AMT);
        vm.prank(attacker);
        vm.expectRevert(PinnedPay.NotAuthorized.selector);
        pp.cancelPending(FILE);
    }

    // ── freezing ────────────────────────────────────────────────────────────

    function test_freezeBlocksPaymentUntilGuardianLifts() public {
        _pin(H1, escrow, AMT);
        vm.prank(guardian);
        pp.freeze(FILE);
        vm.prank(buyer);
        vm.expectRevert(PinnedPay.FileIsFrozen.selector);
        pp.pay(FILE, H1, escrow, AMT);

        // the admin key cannot lift it: a thief cannot undo the owner's freeze
        vm.prank(admin);
        vm.expectRevert(PinnedPay.NotGuardian.selector);
        pp.unfreeze(FILE);

        vm.prank(guardian);
        pp.unfreeze(FILE);
        vm.prank(buyer);
        pp.pay(FILE, H1, escrow, AMT);
        _eq(usdc.balanceOf(escrow), AMT, "paid after unfreeze");
    }

    function test_guardianCannotPinOrRedirect() public {
        _pin(H1, escrow, AMT);
        vm.prank(guardian);
        vm.expectRevert(PinnedPay.NotAdmin.selector);
        pp.pin(FILE, H2, "blob2", 1, attacker, AMT);
    }

    // ── closing ─────────────────────────────────────────────────────────────

    function test_paidInFullClosesTheFile() public {
        _pin(H1, escrow, AMT);
        vm.prank(buyer);
        pp.pay(FILE, H1, escrow, AMT);
        (PinnedPay.Pin memory a,) = pp.getPin(FILE);
        require(a.closed, "closed");
        vm.prank(admin);
        vm.expectRevert(PinnedPay.FileIsClosed.selector);
        pp.pin(FILE, H2, "blob2", 1, attacker, AMT);
        vm.prank(buyer);
        vm.expectRevert(PinnedPay.FileIsClosed.selector);
        pp.pay(FILE, H1, escrow, 1);
    }

    // ── admin hand-over ─────────────────────────────────────────────────────

    function test_adminHandOverWaitsAndGuardianCanVeto() public {
        vm.prank(admin); // the stolen key tries to take over the contract
        pp.proposeAdmin(attacker);
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(PinnedPay.TooEarly.selector, uint64(1060)));
        pp.acceptAdmin();
        vm.prank(guardian);
        pp.cancelAdminTransfer();
        vm.warp(2000);
        vm.prank(attacker);
        vm.expectRevert(PinnedPay.NotAuthorized.selector);
        pp.acceptAdmin();
        require(pp.admin() == admin, "admin kept");
    }

    function test_adminHandOverCompletes() public {
        address next = address(0x2EC0);
        vm.prank(admin);
        pp.proposeAdmin(next);
        vm.warp(1060);
        vm.prank(next);
        pp.acceptAdmin();
        require(pp.admin() == next && pp.pendingAdmin() == address(0), "handed over");
    }

    function test_keysMustDiffer() public {
        vm.expectRevert(PinnedPay.SameKey.selector);
        new PinnedPay(address(usdc), admin, admin, COOLDOWN, "0xpub");
        vm.prank(guardian);
        vm.expectRevert(PinnedPay.SameKey.selector);
        pp.setGuardian(admin);
    }

    // ── one-signature payments (EIP-3009) ───────────────────────────────────

    function test_payWithAuthorization() public {
        _pin(H1, escrow, AMT);
        (uint8 v, bytes32 r, bytes32 s) = _sign(H1, escrow, AMT, bytes32("s1"));
        _payAuth(H1, escrow, AMT, bytes32("s1"), v, r, s);
        _eq(usdc.balanceOf(escrow), AMT, "escrow paid by relayer-submitted signature");
        _eq(usdc.balanceOf(address(pp)), 0, "contract holds nothing");
    }

    /// The buyer signed for rev 1. Staff re-pin rev 2 (same payee) before it lands: the
    /// signature no longer matches anything the contract will accept.
    function test_signatureDiesWhenThePinMoves() public {
        _pin(H1, escrow, AMT);
        (uint8 v, bytes32 r, bytes32 s) = _sign(H1, escrow, AMT, bytes32("s1"));
        vm.prank(admin);
        pp.pin(FILE, H2, "blob2", 1, escrow, AMT);
        vm.expectRevert(abi.encodeWithSelector(PinnedPay.HashMismatch.selector, H2, H1));
        _payAuth(H1, escrow, AMT, bytes32("s1"), v, r, s);
        // quoting the new hash with the old signature fails inside USDC: the nonce differs
        vm.expectRevert(bytes("invalid signature"));
        _payAuth(H2, escrow, AMT, bytes32("s1"), v, r, s);
    }

    /// A relayer cannot reuse the buyer's signature for a different payee after a change.
    function test_signatureBindsThePayee() public {
        _pin(H1, escrow, AMT);
        (uint8 v, bytes32 r, bytes32 s) = _sign(H1, escrow, AMT, bytes32("s1"));
        vm.prank(admin);
        pp.pin(FILE, H1, "blob", 0, attacker, AMT); // same doc hash, new payee (stolen key)
        vm.warp(block.timestamp + COOLDOWN + 1);
        vm.expectRevert(bytes("invalid signature"));
        _payAuth(H1, attacker, AMT, bytes32("s1"), v, r, s);
        _eq(usdc.balanceOf(attacker), 0, "attacker got nothing");
    }

    function test_signatureCannotBeReplayed() public {
        _pin(H1, escrow, AMT);
        (uint8 v, bytes32 r, bytes32 s) = _sign(H1, escrow, 10_000e6, bytes32("s1"));
        _payAuth(H1, escrow, 10_000e6, bytes32("s1"), v, r, s);
        vm.expectRevert(bytes("authorization is used or canceled"));
        _payAuth(H1, escrow, 10_000e6, bytes32("s1"), v, r, s);
    }

    function test_signatureForAnotherAmountFails() public {
        _pin(H1, escrow, AMT);
        (uint8 v, bytes32 r, bytes32 s) = _sign(H1, escrow, 1e6, bytes32("s1"));
        vm.expectRevert(bytes("invalid signature"));
        _payAuth(H1, escrow, AMT, bytes32("s1"), v, r, s);
    }

    // ── journal ─────────────────────────────────────────────────────────────

    /// The whole drill, read back from the journal in order: pin, thief queues a payee,
    /// guardian cancels, freeze, unfreeze, signed payment, close.
    function test_journalTellsTheWholeStory() public {
        _pin(H1, escrow, AMT);
        vm.prank(admin);
        pp.pin(FILE, H2, "blob2", 1, attacker, AMT);
        vm.prank(guardian);
        pp.cancelPending(FILE);
        vm.prank(guardian);
        pp.freeze(FILE);
        vm.prank(guardian);
        pp.unfreeze(FILE);
        (uint8 v, bytes32 r, bytes32 s) = _sign(H1, escrow, AMT, bytes32("s1"));
        _payAuth(H1, escrow, AMT, bytes32("s1"), v, r, s);

        PinnedPay.Entry[] memory j = pp.journal(FILE);
        _eq(j.length, 7, "seven entries");
        require(j[0].kind == PinnedPay.Kind.Pinned && j[0].docHash == H1 && j[0].actor == admin, "pinned");
        require(j[1].kind == PinnedPay.Kind.ChangeQueued && j[1].payTo == attacker, "queued to attacker");
        require(j[2].kind == PinnedPay.Kind.ChangeCancelled && j[2].actor == guardian, "guardian cancelled");
        require(j[3].kind == PinnedPay.Kind.Frozen && j[4].kind == PinnedPay.Kind.Unfrozen, "freeze, unfreeze");
        require(j[5].kind == PinnedPay.Kind.Paid && j[5].actor == buyer && j[5].amount == AMT && j[5].docHash == H1, "paid by buyer");
        require(j[6].kind == PinnedPay.Kind.Closed && j[6].amount == AMT, "closed");
    }

    function test_journalRecordsPromotion() public {
        _pin(H1, escrow, AMT);
        vm.prank(admin);
        pp.pin(FILE, H2, "blob2", 1, attacker, AMT);
        vm.warp(block.timestamp + COOLDOWN);
        pp.promote(FILE);
        PinnedPay.Entry[] memory j = pp.journal(FILE);
        require(j[2].kind == PinnedPay.Kind.ChangePromoted && j[2].payTo == attacker && j[2].docHash == H2, "promoted");
    }

    /// A failed payment leaves no journal line: the revert unwinds the entry with the transfer.
    function test_revertedPaymentLeavesNoEntry() public {
        _pin(H1, escrow, AMT);
        (uint8 v, bytes32 r, bytes32 s) = _sign(H1, escrow, 1e6, bytes32("s1"));
        vm.expectRevert(bytes("invalid signature"));
        _payAuth(H1, escrow, AMT, bytes32("s1"), v, r, s);
        _eq(pp.journalLength(FILE), 1, "only the pin");
    }

    // ── fuzz ────────────────────────────────────────────────────────────────

    /// Any split of payments up to the amount lands at the payee; the file closes exactly
    /// when the total is reached and never accepts a cent more.
    function testFuzz_partialPaymentsNeverExceedAmount(uint256 a1, uint256 a2) public {
        a1 = 1 + (a1 % AMT);
        a2 = 1 + (a2 % AMT);
        _pin(H1, escrow, AMT);
        vm.prank(buyer);
        pp.pay(FILE, H1, escrow, a1);
        if (a1 == AMT) {
            // paid in full by the first payment: the file is closed for good, not merely full
            vm.prank(buyer);
            vm.expectRevert(PinnedPay.FileIsClosed.selector);
            pp.pay(FILE, H1, escrow, a2);
        } else if (a1 + a2 > AMT) {
            vm.prank(buyer);
            vm.expectRevert(abi.encodeWithSelector(PinnedPay.Overpayment.selector, AMT - a1));
            pp.pay(FILE, H1, escrow, a2);
        } else {
            vm.prank(buyer);
            pp.pay(FILE, H1, escrow, a2);
        }
        (PinnedPay.Pin memory p,) = pp.getPin(FILE);
        require(p.paid <= p.amount, "paid <= amount");
        require(p.closed == (p.paid == p.amount), "closed iff paid in full");
        _eq(usdc.balanceOf(escrow), p.paid, "payee holds exactly what was paid");
    }

    /// Whatever wrong hash a payer quotes, nothing moves.
    function testFuzz_anyOtherHashIsRejected(bytes32 h) public {
        if (h == H1) return;
        _pin(H1, escrow, AMT);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(PinnedPay.HashMismatch.selector, H1, h));
        pp.pay(FILE, h, escrow, 1);
    }

    /// A payee change is never payable a second before its cooldown ends.
    function testFuzz_cooldownHolds(uint256 wait) public {
        wait = wait % (2 * COOLDOWN);
        _pin(H1, escrow, AMT);
        vm.prank(admin);
        pp.pin(FILE, H2, "blob2", 1, attacker, AMT);
        vm.warp(block.timestamp + wait);
        (PinnedPay.Pin memory a,) = pp.getPin(FILE);
        if (wait < COOLDOWN) require(a.payTo == escrow, "old payee until cooldown ends");
        else require(a.payTo == attacker, "new payee after cooldown");
    }

    // ── registry ────────────────────────────────────────────────────────────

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
