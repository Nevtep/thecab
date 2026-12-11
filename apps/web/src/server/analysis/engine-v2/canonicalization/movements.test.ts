import assert from "node:assert/strict";
import test from "node:test";

import { extractCanonicalMovements, persistCanonicalMovements } from "@/server/analysis/engine-v2/canonicalization";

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

const WETH = "0x4200000000000000000000000000000000000006";
const DEPOSIT = "0xe1fffcc4923d04b559f4d29a8bfc6cda04eb5b0d3c460751c2402c5c5cc9109c";
const WITHDRAWAL = "0x7fcf532c15f0a6db0bd6d0e038bea71d30d808c7d98cb3bf7268a95bf5081b65";
const topicOf = (address: string) => `0x${address.slice(2).padStart(64, "0")}`;
const wad = (amount: bigint) => `0x${amount.toString(16).padStart(64, "0")}`;

test("a wrap or unwrap made by the wallet moves its WETH balance", () => {
  const movements = extractCanonicalMovements({
    chainId: 8453,
    walletAddress,
    transaction: {
      hash: "0xwrap",
      from_address: walletAddress,
      to_address: WETH,
      value: "70",
      logs: [
        { address: WETH, log_index: "0", topic0: DEPOSIT, topic1: topicOf(walletAddress), data: wad(70n) },
        { address: WETH, log_index: "1", topic0: WITHDRAWAL, topic1: topicOf(walletAddress), data: wad(20n) },
      ],
    },
  });

  const weth = movements.filter((movement) => movement.tokenAddress === WETH);
  assert.deepEqual(
    weth.map((movement) => [movement.direction, movement.amountRaw, movement.movementKind, movement.assetType]),
    [["in", "70", "wrap", "erc20"], ["out", "20", "unwrap", "erc20"]],
  );
});

test("a wrap on a leaf chain moves the WETH of that chain, and a chain without a verified WETH9 records none", () => {
  const wrapOn = (chainId: number, weth: string) => extractCanonicalMovements({
    chainId,
    walletAddress,
    transaction: {
      hash: `0xwrap${chainId}`,
      from_address: walletAddress,
      to_address: weth,
      value: "70",
      logs: [{ address: weth, log_index: "0", topic0: DEPOSIT, topic1: topicOf(walletAddress), data: wad(70n) }],
    },
  }).filter((movement) => movement.movementKind === "wrap").map((movement) => [movement.tokenAddress, movement.amountRaw]);
  assert.deepEqual(wrapOn(1, "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2"), [["0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2", "70"]]);
  // Arbitrum's WETH is not a WETH9 deployment (no Deposit event): nothing is read as a wrap.
  assert.deepEqual(wrapOn(42161, "0x82af49447d8a07e3bd95bd0d56f35241523fbab1"), []);
});

test("a wrap made by another contract is not a wallet movement", () => {
  const movements = extractCanonicalMovements({
    chainId: 8453,
    walletAddress,
    transaction: {
      hash: "0xrouter",
      value: "0",
      logs: [{ address: WETH, log_index: "0", topic0: DEPOSIT, topic1: topicOf("0x0000000000000000000000000000000000000009"), data: wad(5n) }],
    },
  });

  assert.equal(movements.length, 0);
});

type StoredMovement = { canonicalTransactionId: string; movementIndex: number; movementKind: string };

/** Keeps rows unique by movement index, like the table's identity index. */
function movementTable(rows: StoredMovement[]) {
  const insert = () => ({
    values: (values: StoredMovement[]) => ({
      onConflictDoNothing: async () => {
        for (const value of values) {
          if (!rows.some((row) => row.movementIndex === value.movementIndex)) rows.push(value);
        }
      },
    }),
  });
  const db = {
    insert,
    delete: () => ({ where: async () => { rows.splice(0, rows.length); } }),
    transaction: async (work: (tx: unknown) => Promise<unknown>) => work(db),
  };
  return db;
}

test("re-canonicalizing a transaction replaces its stored movements, so a new movement never shifts old ones", async () => {
  // Stored before unwraps were extracted: the ETH receipt alone, at index 0.
  const rows: StoredMovement[] = [{ canonicalTransactionId: "ct-1", movementIndex: 0, movementKind: "internal_transfer" }];
  await persistCanonicalMovements({
    db: movementTable(rows) as never,
    canonicalTransactionId: "ct-1",
    chainId: 8453,
    walletAddress,
    transaction: {
      hash: "0xunwrap",
      from_address: walletAddress,
      to_address: WETH,
      value: "0",
      logs: [{ address: WETH, log_index: "0", topic0: WITHDRAWAL, topic1: topicOf(walletAddress), data: wad(20n) }],
      internal_transactions: [{ from: WETH, to: walletAddress, value: "20" }],
    } as never,
  });

  assert.deepEqual(
    rows.map((row) => [row.movementIndex, row.movementKind]).sort(),
    [[0, "unwrap"], [1, "internal_transfer"]],
  );
});
