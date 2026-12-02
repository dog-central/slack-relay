import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import vm from 'node:vm';

const source = (await readFile(new URL('../relay.mjs', import.meta.url), 'utf8'))
  .replace(/^import .*;\r?\n/gm, '')
  .split('const directory = await mkdtemp(')[0];
const channel = 'C123456789';
const threadTs = '1795000000.000001';
const indexTs = '1795000000.000002';
const targets = ['📌 오늘 주목 3건', '🟣 신규 발굴 4건', '🟡 추적 변화 22건']
  .map((label, index) => ({ label, ts: `1795000000.00000${index + 3}` }));
const payload = { destination: 'sector', expected_channel: channel,
  thread_index: { thread_ts: threadTs, index_ts: indexTs, targets } };

function relay({ unrelated = null, history = '', linkResponse = null, updateResponse = null, postResponse = null } = {}) {
  const updates = [];
  const posts = [];
  const waits = [];
  const context = vm.createContext({
    process: { env: { SLACK_BOT_TOKEN: 'test-token', SLACK_SECTOR_CHANNEL_ID: channel,
      SLACK_CHART_SIGNAL_CHANNEL_ID: channel, SLACK_LOG_CHANNEL_ID: channel, SLACK_ERROR_CHANNEL_ID: channel,
      SLACK_HISTORY_CHANNEL_ID: history } },
    DefaultArtifactClient: class {},
    AbortSignal, URL, URLSearchParams, delay: async ms => { waits.push(ms); },
    fetch: async (url, options) => {
      if (url.pathname === '/api/chat.getPermalink') {
        assert.equal(options.method, 'GET');
        assert.equal(url.searchParams.get('channel'), channel);
        const ts = url.searchParams.get('message_ts');
        const failure = linkResponse?.(ts);
        if (failure) return failure;
        const parent = ts === unrelated ? '1795000000.900000' : threadTs;
        return { ok: true, json: async () => ({ ok: true, channel,
          permalink: `https://example.slack.com/archives/${channel}/p${ts.replace('.', '')}?thread_ts=${parent}&cid=${channel}` }) };
      }
      if (url.pathname === '/api/chat.postMessage') {
        const body = JSON.parse(options.body);
        posts.push(body);
        const failure = postResponse?.(body);
        if (failure) return failure;
        return { ok: true, json: async () => ({ ok: true, channel: body.channel,
          ts: body.thread_ts ? indexTs : threadTs, message: { thread_ts: body.thread_ts } }) };
      }
      assert.equal(url.pathname, '/api/chat.update');
      assert.equal(options.method, 'POST');
      const body = JSON.parse(options.body);
      updates.push(body);
      const failure = updateResponse?.();
      if (failure) return failure;
      return { ok: true, json: async () => ({ ok: true, channel: body.channel, ts: body.ts }) };
    },
  });
  vm.runInContext(source + '\nglobalThis.handle = handleRequest; globalThis.batch = postBatch;', context);
  return { handle: context.handle, batch: context.batch, updates, posts, waits };
}

test('updates the original first comment with verified links to each reply', async () => {
  const { handle, updates } = relay();
  const result = await handle(payload);
  assert.equal(result.status, 'sent');
  assert.equal(result.slack_ts, indexTs);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].channel, channel);
  assert.equal(updates[0].ts, indexTs);
  assert.deepEqual(updates[0].text.split('\n').slice(1), targets.map(({ label, ts }) =>
    `<https://example.slack.com/archives/${channel}/p${ts.replace('.', '')}?thread_ts=${threadTs}&cid=${channel}|${label}>`));
  assert.equal(updates[0].blocks[0].level, 2);
  assert.equal(updates[0].blocks[1].text.text, updates[0].text.split('\n').slice(1).join('\n'));
});

test('posts history only through the configured destination', async () => {
  const history = 'C987654321';
  const { handle, posts } = relay({ history });
  const request = { destination: 'history', expected_channel: history, text: '[2026-11-27-History]' };
  assert.equal((await handle({ routes: ['history'] })).routes.history, history);
  assert.equal((await handle({ ...request, expected_channel: channel })).error, 'configured_destination_changed');
  assert.equal((await relay().handle(request)).error, 'slack_channel_or_token_not_configured');
  assert.equal((await handle(request)).status, 'sent');
  assert.equal((await handle({ ...request, text: 'Review', thread_ts: threadTs })).status, 'sent');
  assert.deepEqual(posts.map(({ channel, thread_ts }) => [channel, thread_ts]), [[history, undefined], [history, threadTs]]);
});

test('returns permitted discovery permalinks from the sector channel', async () => {
  const { handle, posts } = relay();
  const ts = targets[0].ts;
  const request = { destination: 'sector', expected_channel: channel, permalinks: [ts, ts] };
  const result = await handle(request);
  assert.equal(result.status, 'permalinks');
  assert.equal(result.permalinks[ts], `https://example.slack.com/archives/${channel}/p${ts.replace('.', '')}?thread_ts=${threadTs}&cid=${channel}`);
  assert.equal((await handle({ ...request, destination: 'history' })).error, 'invalid_permalink_request');
  assert.deepEqual(posts, []);
});

test('does not edit a reply with cross-thread targets or a changed destination', async () => {
  const { handle, updates } = relay({ unrelated: targets[2].ts });
  assert.equal((await handle(payload)).error, 'thread_index_links_unconfirmed');
  assert.equal((await handle({ ...payload, expected_channel: 'C999999999' })).error, 'invalid_thread_index');
  assert.deepEqual(updates, []);
});

test('retries transient permalink and index-edit HTTP failures on the same reply', async () => {
  let linkAttempts = 0;
  let updateAttempts = 0;
  const { handle, updates, waits } = relay({
    linkResponse: ts => ts === indexTs && ++linkAttempts === 1
      ? { ok: false, status: 429, headers: new Headers({ 'Retry-After': '2' }) } : null,
    updateResponse: () => ++updateAttempts === 1
      ? { ok: false, status: 503, headers: new Headers() } : null,
  });
  assert.equal((await handle(payload)).status, 'sent');
  assert.equal(linkAttempts, 2);
  assert.deepEqual(waits, [2000, 1000]);
  assert.equal(updates.length, 2);
  assert.deepEqual(updates[0], updates[1]);
});

test('does not edit the index when Slack asks for a longer rate-limit wait', async () => {
  const { handle, updates, waits } = relay({
    linkResponse: ts => ts === indexTs
      ? { ok: false, status: 429, headers: new Headers({ 'Retry-After': '90' }) } : null,
  });
  assert.equal((await handle(payload)).error, 'thread_index_links_rate_limited');
  assert.deepEqual(updates, []);
  assert.deepEqual(waits, []);
});

test('checkpoints each batch receipt before posting again and stops at the first rate limit', async () => {
  const order = [];
  const { batch, posts, waits } = relay({ postResponse: body => {
    order.push(body.text);
    return body.text === 'pause' ? {ok:false,status:429,headers:new Headers({'Retry-After':'31'})} : null;
  }});
  const messages = ['first', 'pause', 'later'].map(text => ({
    destination:'sector', expected_channel:channel, thread_ts:threadTs, text,
  }));
  const result = await batch({messages}, async (receipt,index) => { order.push(receipt.status + index); });
  assert.deepEqual(order, ['first','sent0','pause','failed1']);
  assert.equal(result.status,'batch');
  assert.equal(result.results[1].retry_after,31);
  assert.equal(posts.length,2);
  assert.deepEqual(waits,[1100]);
});

test('named routes keep the dated parent and format the detail reply', async () => {
  const title = '[2026-11-25-Report]';
  const blocks = [{ type: 'header', level: 2, text: { type: 'plain_text', text: 'Details' } }];
  for (const destination of ['chart', 'log', 'error', 'sector']) {
    const { handle, posts } = relay();
    const result = await handle({ destination, expected_channel: channel, title, text: 'Details', blocks });
    assert.equal(result.slack_ts, threadTs);
    assert.equal(posts[0].text, title);
    assert.deepEqual(posts[0].blocks, [{ type: 'header', level: 1, text: { type: 'plain_text', text: title } }]);
    assert.equal(posts[1].thread_ts, threadTs);
    assert.deepEqual(posts[1].blocks, blocks);
  }
});

test('validates an optional header level before posting', async () => {
  const { handle, posts } = relay();
  const request = { destination: 'sector', expected_channel: channel, text: '[2026-11-25-Report]' };
  const header = { type: 'header', text: { type: 'plain_text', text: 'Report' } };
  for (const block of [{ ...header, level: 0 }, { ...header, level: 5 }, { ...header, level: '2' },
    { ...header, style: 'big' }]) {
    assert.equal((await handle({ ...request, blocks: [block] })).error, 'invalid_blocks');
  }
  assert.equal(posts.length, 0);
  for (const block of [header, { ...header, level: 1 }, { ...header, level: 4 }]) {
    assert.equal((await handle({ ...request, blocks: [block] })).status, 'sent');
    assert.deepEqual(posts.at(-1).blocks, [block]);
  }
});
