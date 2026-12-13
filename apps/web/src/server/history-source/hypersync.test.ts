import assert from "node:assert/strict";
import test from "node:test";

import { assembleNftTransfers, buildContractLogsQuery, buildHyperSyncQuery, buildNftTransferQuery, buildTransactionsByHashQuery, assembleTransactions, createHyperSyncHistorySource, HistorySourceError } from "./hypersync";
import { normalizeLog } from "./normalize";

const WALLET = "0x0ecd939b7fca4dc4a0675d8d28bad12cefae0954";
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const pad = (address: string) => `0x${"0".repeat(24)}${address.slice(2)}`;

const chunk = {
  blocks: [{ number: 36078307, hash: "0xblock", timestamp: "0x68d75aa9" }],
  transactions: [{
    block_number: 36078307, transaction_index: 228, hash: "0xABC", from: WALLET,
    to: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", value: "0x0", gas: "0x10860",
    gas_price: "0x38e2f1", effective_gas_price: "0x38e2f1", gas_used: "0xd88d", nonce: "0x0",
    input: "0x095ea7b3", status: "0x1", l1_fee: "0x1d4c",
  }],
  logs: [{
    block_number: 36078307, log_index: 1179, transaction_hash: "0xabc",
    address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", data: `0x${"0".repeat(56)}1bf08eb00`,
    topic0: "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925",
    topic1: pad(WALLET), topic2: pad("0x01d40099fcd87c018969b0e8d4ab1633fb34763c"), topic3: null,
  }],
};

test("assembleTransactions produces the engine transaction shape with exact quantities", () => {
  const [tx] = assembleTransactions({
    chunks: [chunk],
    internalTransfers: [{ transactionHash: "0xAbC", from: "0xAA", to: WALLET, value: 19000000000000000n }],
  });
  assert.equal(tx.hash, "0xabc");
  assert.equal(tx.block_number, "36078307");
  assert.equal(tx.transaction_index, "228");
  assert.equal(tx.receipt_status, "1");
  assert.equal(tx.value, "0");
  assert.equal(tx.block_hash, "0xblock");
  assert.equal(tx.block_timestamp, new Date(0x68d75aa9 * 1000).toISOString());
  assert.equal(tx.internal_transactions?.[0]?.value, "19000000000000000");
  assert.equal(tx.logs?.[0]?.decoded_event?.label, "Approval");
  assert.equal(tx.decoded_call, null);
  // fee = gas_used * effective_gas_price + l1_fee, exact wei rendered as ETH
  assert.equal(tx.transaction_fee, "0.000000206739263805".replace("206739263805", String(0xd88dn * 0x38e2f1n + 0x1d4cn).padStart(12, "0")));
});

test("transfer hints cover ERC-20 (amount) and ERC-721 (tokenId) and nothing else", () => {
  const erc20 = normalizeLog({
    transactionHash: "0x1", logIndex: 1n, address: "0xtoken", data: "0x" + "0".repeat(63) + "5",
    topics: [TRANSFER, pad(WALLET), pad("0x01d40099fcd87c018969b0e8d4ab1633fb34763c"), null],
  });
  assert.deepEqual(erc20.decoded_event?.params?.map((p) => [p.name, p.value]).slice(2), [["amount", "5"]]);
  const erc721 = normalizeLog({
    transactionHash: "0x1", logIndex: 2n, address: "0xnft", data: "0x",
    topics: [TRANSFER, pad(WALLET), pad("0x01d40099fcd87c018969b0e8d4ab1633fb34763c"), "0x" + "0".repeat(63) + "7"],
  });
  assert.equal(erc721.decoded_event?.params?.[2]?.name, "tokenId");
  assert.equal(erc721.decoded_event?.params?.[2]?.value, "7");
  const unknown = normalizeLog({ transactionHash: "0x1", logIndex: 3n, address: "0xpool", data: "0x", topics: ["0xdead", null, null, null] });
  assert.equal(unknown.decoded_event, null);
});

function jsonResponse(body: unknown, init: { status?: number; headers?: Record<string, string> } = {}) {
  return new Response(JSON.stringify(body), { status: init.status ?? 200, headers: init.headers });
}

test("fetchPage follows next_block, stops at the chain tip and returns a null cursor", async () => {
  const requests: Array<{ from_block: number }> = [];
  const source = createHyperSyncHistorySource({
    token: "test-token",
    fetchImpl: (async (_url: unknown, init: RequestInit) => {
      requests.push(JSON.parse(String(init.body)));
      return requests.length === 1
        ? jsonResponse({ data: [chunk], next_block: 36100000, archive_height: 40000000 })
        : jsonResponse({ data: [], next_block: 40000001, archive_height: 40000000 });
    }) as typeof fetch,
  });
  const page = await source.fetchPage({ chainId: 8453, walletAddress: WALLET, limit: 100 });
  assert.deepEqual(requests.map((r) => r.from_block), [0, 36100000]);
  assert.equal(page.cursor, null);
  assert.equal(page.result.length, 1);
});

test("fetchPage returns a cursor when the page limit is reached before the tip", async () => {
  const source = createHyperSyncHistorySource({
    token: "test-token",
    fetchImpl: (async () => jsonResponse({ data: [chunk], next_block: 36100000, archive_height: 40000000 })) as typeof fetch,
  });
  const page = await source.fetchPage({ chainId: 8453, walletAddress: WALLET, limit: 1 });
  assert.equal(page.cursor, "36100000");
});

test("fetchPage retries 429 using the rate-limit reset and never leaks the token in errors", async () => {
  const waits: number[] = [];
  let calls = 0;
  const source = createHyperSyncHistorySource({
    token: "secret-token",
    sleep: async (ms) => { waits.push(ms); },
    fetchImpl: (async () => {
      calls += 1;
      if (calls === 1) return jsonResponse({}, { status: 429, headers: { "x-ratelimit-reset": "2" } });
      return jsonResponse({ data: [], next_block: 10, archive_height: 5 });
    }) as typeof fetch,
  });
  await source.fetchPage({ chainId: 8453, walletAddress: WALLET });
  assert.deepEqual(waits, [2000]);

  const failing = createHyperSyncHistorySource({
    token: "secret-token",
    fetchImpl: (async () => jsonResponse({ error: "bad secret-token" }, { status: 401 })) as typeof fetch,
  });
  await assert.rejects(() => failing.fetchPage({ chainId: 8453, walletAddress: WALLET }), (error: unknown) => {
    assert.ok(error instanceof HistorySourceError);
    assert.doesNotMatch(error.message, /secret-token/);
    return true;
  });
});

test("fetchPage refuses to loop when next_block does not advance", async () => {
  const source = createHyperSyncHistorySource({
    token: "t",
    fetchImpl: (async () => jsonResponse({ data: [], next_block: 0, archive_height: 100 })) as typeof fetch,
  });
  await assert.rejects(() => source.fetchPage({ chainId: 8453, walletAddress: WALLET }), /did not advance/);
});

test("hashRequest is stable per wallet/cursor and parsePage reads stored pages", () => {
  const source = createHyperSyncHistorySource({ token: "t" });
  const a = source.hashRequest({ chainId: 8453, walletAddress: WALLET.toUpperCase().replace("0X", "0x") });
  assert.equal(a, source.hashRequest({ chainId: 8453, walletAddress: WALLET }));
  assert.notEqual(a, source.hashRequest({ chainId: 8453, walletAddress: WALLET, cursor: "5" }));
  assert.equal(source.parsePage({ cursor: "9", result: [{ hash: "0x1" }] }).providerRowCount, 1);
});

test("NFT transfer query pins contract, Transfer topic0 and the padded token id", () => {
  const query = buildNftTransferQuery({ contractAddress: "0xABCDEF0000000000000000000000000000000001", tokenIdTopic: "0x" + "0".repeat(63) + "7", fromBlock: 5n });
  assert.deepEqual(query.logs[0].address, ["0xabcdef0000000000000000000000000000000001"]);
  assert.deepEqual(query.logs[0].topics, [[TRANSFER], [], [], ["0x" + "0".repeat(63) + "7"]]);
  assert.equal(query.from_block, 5);
});

test("assembleNftTransfers maps topics to from/to and attaches block timestamps", () => {
  const [transfer] = assembleNftTransfers([{
    blocks: [{ number: 10, timestamp: "0x64" }],
    logs: [{ block_number: 10, transaction_hash: "0xAA", topic1: pad("0x00000000000000000000000000000000000000f1"), topic2: pad(WALLET) }],
  }]);
  assert.equal(transfer.transactionHash, "0xaa");
  assert.equal(transfer.fromAddress, "0x00000000000000000000000000000000000000f1");
  assert.equal(transfer.toAddress, WALLET);
  assert.equal(transfer.blockTimestamp, new Date(100 * 1000).toISOString());
});

test("fetchPage fetches by hash the transactions that only appear as internal transfers and keeps raw chunks", async () => {
  const OTHER = "0x00000000000000000000000000000000000000f9";
  const bodies: Array<{ transactions: unknown[] }> = [];
  const source = createHyperSyncHistorySource({
    token: "t",
    loadInternalTransfers: async () => [{ transactionHash: "0xABC", from: OTHER, to: WALLET, value: 7n }],
    fetchImpl: (async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      bodies.push(body);
      const byHash = JSON.stringify(body.transactions).includes("0xabc");
      return jsonResponse(byHash
        ? { data: [{ blocks: [{ number: 5, timestamp: "0x64" }], transactions: [{ hash: "0xabc", block_number: 5, transaction_index: 0, from: OTHER, to: OTHER, value: "0x0" }] }], next_block: 11, archive_height: 10 }
        : { data: [], next_block: 11, archive_height: 10 });
    }) as unknown as typeof fetch,
  });
  const page = await source.fetchPage({ chainId: 8453, walletAddress: WALLET });
  assert.equal(page.result.length, 1);
  assert.equal(page.result[0].hash, "0xabc");
  assert.equal(page.result[0].internal_transactions?.[0]?.value, "7");
  assert.ok(Array.isArray(page.rawProviderChunks) && page.rawProviderChunks.length > 0);
});

test("fetchPage fails when the by-hash scan does not return a requested transaction", async () => {
  const source = createHyperSyncHistorySource({
    token: "t",
    loadInternalTransfers: async () => [{ transactionHash: "0xdead", from: null, to: WALLET, value: 1n }],
    fetchImpl: (async () => jsonResponse({ data: [], next_block: 11, archive_height: 10 })) as unknown as typeof fetch,
  });
  await assert.rejects(() => source.fetchPage({ chainId: 8453, walletAddress: WALLET }), /did not return 1 transaction/);
});

test("findNftTransfers fails instead of returning partial history when the tip is never reached", async () => {
  let block = 0;
  const source = createHyperSyncHistorySource({
    token: "t",
    fetchImpl: (async () => {
      block += 1;
      return jsonResponse({ data: [], next_block: block, archive_height: 1_000_000 });
    }) as unknown as typeof fetch,
  });
  await assert.rejects(
    () => source.findNftTransfers({ chainId: 8453, contractAddress: WALLET, tokenId: "1" }),
    /stopped before reaching the archive tip/,
  );
});

test("fetchPage keeps scanning by hash past the per-page request budget until the range is covered", async () => {
  const OTHER = "0x00000000000000000000000000000000000000f9";
  let lookups = 0;
  const source = createHyperSyncHistorySource({
    token: "t",
    loadInternalTransfers: async () => [{ transactionHash: "0xabc", from: OTHER, to: WALLET, value: 1n }],
    fetchImpl: (async (_url: string, init: { body: string }) => {
      const body = JSON.parse(init.body);
      if (!JSON.stringify(body.transactions).includes("0xabc")) {
        return jsonResponse({ data: [], next_block: 100, archive_height: 99 });
      }
      lookups += 1;
      const next = body.from_block + 10;
      const found = next >= 100;
      return jsonResponse({
        data: found ? [{ blocks: [{ number: 95, timestamp: "0x64" }], transactions: [{ hash: "0xabc", block_number: 95, transaction_index: 0, from: OTHER, to: OTHER, value: "0x0" }] }] : [],
        next_block: next,
        archive_height: 99,
      });
    }) as unknown as typeof fetch,
  });
  const page = await source.fetchPage({ chainId: 8453, walletAddress: WALLET });
  assert.equal(lookups, 10);
  assert.equal(page.result[0]?.hash, "0xabc");
});

test("assembleTransactions rejects a transaction missing its index or value instead of dropping or zeroing it", () => {
  const [row] = chunk.transactions;
  for (const broken of [{ ...row, transaction_index: null }, { ...row, value: undefined }]) {
    assert.throws(
      () => assembleTransactions({ chunks: [{ ...chunk, transactions: [broken] }] }),
      /HYPERSYNC_MALFORMED_TRANSACTION:0xABC/,
    );
  }
});

test("assembleTransactions rejects a log missing its index or transaction hash instead of dropping it", () => {
  const [log] = chunk.logs;
  for (const broken of [{ ...log, log_index: null }, { ...log, transaction_hash: null }]) {
    assert.throws(
      () => assembleTransactions({ chunks: [{ ...chunk, logs: [broken] }] }),
      /HYPERSYNC_MALFORMED_LOG/,
    );
  }
});

test("history query matches Transfer logs that move assets from or to the wallet, not only its own transactions", () => {
  const query = buildHyperSyncQuery({ walletAddress: WALLET.toUpperCase().replace("0X", "0x"), fromBlock: 5n });
  assert.deepEqual(query.transactions, [{ from: [WALLET] }, { to: [WALLET] }]);
  assert.deepEqual(query.logs, [
    { topics: [[TRANSFER], [pad(WALLET)]] },
    { topics: [[TRANSFER], [], [pad(WALLET)]] },
  ]);
  assert.equal(query.join_mode, "JoinAll");
});

test("by-hash query matches only the requested hashes", () => {
  const query = buildTransactionsByHashQuery({ hashes: ["0xABC"], fromBlock: 1n, toBlock: 9n });
  assert.deepEqual(query.transactions, [{ hash: ["0xabc"] }]);
  assert.deepEqual(query.logs, []);
});

/** SYNTHETIC log rows of one contract, in the HyperSync response shape. */
const contractLog = (block: number, topic1: string) => ({
  block_number: block, log_index: 0, transaction_hash: "0xAA", address: "0x7B2A2C12DC5EA2A31455952A05031C3E4BB28F3E",
  data: "0x", topic0: TRANSFER, topic1, topic2: null, topic3: null,
});
const CONTRACT = "0x7b2a2c12dc5ea2a31455952a05031c3e4bb28f3e";
const logRequest = { chainId: 8453, address: CONTRACT.toUpperCase().replace("0X", "0x"), topic0s: [TRANSFER], fromBlock: 52688310n };

test("buildContractLogsQuery filters one contract and its event topics from a block", () => {
  assert.deepEqual(buildContractLogsQuery(logRequest), {
    from_block: 52688310,
    logs: [{ address: [CONTRACT], topics: [[TRANSFER]] }],
    field_selection: { log: ["block_number", "log_index", "transaction_hash", "address", "data", "topic0", "topic1", "topic2", "topic3"] },
  });
});

test("findContractLogs reads every page up to the archive tip and says the last block it covered", async () => {
  const from: number[] = [];
  const pages = [
    { data: [{ logs: [contractLog(52688400, pad(WALLET))] }], next_block: 52700000, archive_height: 52800000 },
    { data: [{ logs: [contractLog(52700001, pad(CONTRACT))] }], next_block: 52800001, archive_height: 52800000 },
  ];
  const source = createHyperSyncHistorySource({
    token: "t",
    fetchImpl: (async (_url: string, init: { body: string }) => {
      from.push(JSON.parse(init.body).from_block);
      return jsonResponse(pages[from.length - 1]);
    }) as unknown as typeof fetch,
  });

  const result = await source.findContractLogs(logRequest);

  assert.deepEqual(from, [52688310, 52700000]);
  assert.equal(result.scannedToBlock, 52800000n);
  assert.deepEqual(result.logs.map((log) => [log.blockNumber, log.address, log.topics, log.data]), [
    [52688400n, CONTRACT, [TRANSFER, pad(WALLET)], "0x"],
    [52700001n, CONTRACT, [TRANSFER, pad(CONTRACT)], "0x"],
  ]);
});

test("findContractLogs fails instead of returning a truncated or malformed answer", async () => {
  const sourceOf = (response: (call: number) => unknown) => {
    let calls = 0;
    return createHyperSyncHistorySource({
      token: "t", sleep: async () => undefined,
      fetchImpl: (async () => jsonResponse(response(calls += 1))) as unknown as typeof fetch,
    });
  };
  await assert.rejects(
    () => sourceOf((call) => ({ data: [], next_block: 52688310 + call, archive_height: 60_000_000 })).findContractLogs(logRequest),
    /stopped before reaching the archive tip/,
  );
  await assert.rejects(
    () => sourceOf(() => ({ data: [], next_block: 52688310, archive_height: 60_000_000 })).findContractLogs(logRequest),
    /did not advance/,
  );
  await assert.rejects(
    () => sourceOf(() => ({ data: [{ logs: [{ ...contractLog(1, pad(WALLET)), topic0: null }] }], next_block: 60_000_001, archive_height: 60_000_000 }))
      .findContractLogs(logRequest),
    /HYPERSYNC_MALFORMED_LOG/,
  );
});

/** Never answers; settles only when the caller aborts the request. */
const hangingFetch = (async (_url: unknown, init: RequestInit) => new Promise((_resolve, reject) => {
  const keepAlive = setTimeout(() => reject(new Error("request was never aborted")), 1_000);
  init.signal?.addEventListener("abort", () => {
    clearTimeout(keepAlive);
    reject(init.signal?.reason);
  });
})) as typeof fetch;

test("findContractLogs abandons a request that does not answer in time", async () => {
  const source = createHyperSyncHistorySource({ token: "secret-token", fetchImpl: hangingFetch, contractLogTimeoutMs: 20 });
  await assert.rejects(
    () => source.findContractLogs({ chainId: 8453, address: WALLET, topic0s: [TRANSFER], fromBlock: 1n }),
    { message: "HyperSync contract log request timed out after 20 ms" },
  );
});

test("wallet history requests carry no contract log timeout", async () => {
  const signals: unknown[] = [];
  const source = createHyperSyncHistorySource({
    token: "secret-token",
    contractLogTimeoutMs: 20,
    fetchImpl: (async (_url: unknown, init: RequestInit) => {
      signals.push(init.signal);
      return jsonResponse({ data: [], next_block: 11, archive_height: 10 });
    }) as typeof fetch,
  });
  await source.fetchPage({ chainId: 8453, walletAddress: WALLET });
  assert.deepEqual(signals, [undefined]);
});

test("fetchPage retries network errors and reports the host and cause when they persist", async () => {
  const networkError = () => new TypeError("fetch failed", { cause: Object.assign(new Error("reset"), { code: "ECONNRESET" }) });
  let calls = 0;
  const source = createHyperSyncHistorySource({
    token: "secret-token",
    sleep: async () => {},
    fetchImpl: (async () => {
      calls += 1;
      if (calls === 1) throw networkError();
      return jsonResponse({ data: [], next_block: 10, archive_height: 5 });
    }) as typeof fetch,
  });
  await source.fetchPage({ chainId: 8453, walletAddress: WALLET });
  assert.equal(calls, 2);

  let attempts = 0;
  const down = createHyperSyncHistorySource({
    token: "secret-token",
    sleep: async () => {},
    fetchImpl: (async () => { attempts += 1; throw networkError(); }) as typeof fetch,
  });
  await assert.rejects(() => down.fetchPage({ chainId: 8453, walletAddress: WALLET }), (error: unknown) => {
    assert.ok(error instanceof HistorySourceError);
    assert.equal(error.message, "HyperSync request to https://base.hypersync.xyz failed: ECONNRESET");
    return true;
  });
  assert.equal(attempts, 5);
});

test("each supported chain reads its own HyperSync host; an unsupported chain has none", async () => {
  const urls: string[] = [];
  const source = createHyperSyncHistorySource({
    token: "secret-token",
    sleep: async () => {},
    fetchImpl: (async (url: string) => {
      urls.push(String(url));
      return jsonResponse({ data: [], next_block: 10, archive_height: 5 });
    }) as typeof fetch,
  });
  await source.fetchPage({ chainId: 1, walletAddress: WALLET });
  assert.ok(urls.length > 0 && urls.every((url) => url.startsWith("https://eth.hypersync.xyz/")), urls.join(","));
  await assert.rejects(() => source.fetchPage({ chainId: 999_999, walletAddress: WALLET }), HistorySourceError);
});
