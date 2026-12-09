import assert from "node:assert/strict";
import test from "node:test";

import { extractCanonicalMovements } from "@/server/analysis/engine-v2/canonicalization";

const walletAddress = "0x0000000000000000000000000000000000000001";

test("extractCanonicalMovements captures native inbound transfers", () => {
  const movements = extractCanonicalMovements({
    walletAddress,
    transaction: {
      hash: "0xabc",
      from_address: "0x0000000000000000000000000000000000000002",
      to_address: walletAddress,
      value: "100",
    },
  });

  assert.equal(movements[0]?.assetType, "native");
  assert.equal(movements[0]?.direction, "in");
});

test("extractCanonicalMovements captures ERC20 transfer logs", () => {
  const movements = extractCanonicalMovements({
    walletAddress,
    transaction: {
      hash: "0xabc",
      value: "0",
      logs: [{
        address: "0x0000000000000000000000000000000000000003",
        log_index: "1",
        decoded_event: {
          label: "Transfer",
          params: [
            { name: "from", value: walletAddress },
            { name: "to", value: "0x0000000000000000000000000000000000000002" },
            { name: "amount", value: "50" },
          ],
        },
      }],
    },
  });

  assert.equal(movements[0]?.assetType, "erc20");
  assert.equal(movements[0]?.direction, "out");
  assert.equal(movements[0]?.amountRaw, "50");
});

test("extractCanonicalMovements classifies top-level value between unrelated addresses as internal", () => {
  const wallet = "0x00000000000000000000000000000000000000aa";
  const movements = extractCanonicalMovements({
    walletAddress: wallet,
    transaction: {
      hash: "0xabc",
      from_address: "0x00000000000000000000000000000000000000b1",
      to_address: "0x00000000000000000000000000000000000000c1",
      value: "10",
      logs: [],
      internal_transactions: [{ from: "0x00000000000000000000000000000000000000c1", to: wallet, value: "1" }],
    } as never,
  });
  assert.deepEqual(movements.map((movement) => [movement.amountRaw, movement.direction]), [["10", "internal"], ["1", "in"]]);
});

test("extractCanonicalMovements keeps wallet-sent top-level value as an outflow", () => {
  const wallet = "0x00000000000000000000000000000000000000aa";
  const [movement] = extractCanonicalMovements({
    walletAddress: wallet,
    transaction: { hash: "0xabd", from_address: wallet, to_address: "0x00000000000000000000000000000000000000c1", value: "5", logs: [] } as never,
  });
  assert.equal(movement.direction, "out");
});

test("extractCanonicalMovements records wallet-to-wallet transfers as internal, never as an inflow", () => {
  const wallet = "0x00000000000000000000000000000000000000aa";
  const movements = extractCanonicalMovements({
    walletAddress: wallet,
    transaction: {
      hash: "0xabe",
      from_address: "0x00000000000000000000000000000000000000b1",
      to_address: "0x00000000000000000000000000000000000000c1",
      value: "0",
      logs: [{
        address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
        log_index: "1",
        decoded_event: {
          label: "Transfer",
          params: [{ name: "from", value: wallet }, { name: "to", value: wallet }, { name: "amount", value: "50" }],
        },
      }],
      internal_transactions: [{ from: wallet, to: wallet, value: "3" }],
    } as never,
  });
  assert.deepEqual(movements.map((movement) => movement.direction), ["internal", "internal"]);
});
