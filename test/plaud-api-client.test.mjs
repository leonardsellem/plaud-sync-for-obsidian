import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import process from 'node:process';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';

const root = process.cwd();
const moduleUrl = pathToFileURL(path.join(root, 'src/plaud-api.ts')).href;
const {createPlaudApiClient, PlaudApiError, PLAUD_DEVELOPER_API_DOMAIN, PLAUD_TOKEN_REFRESH_URL} = await import(moduleUrl);
const obsidianAdapterSource = fs.readFileSync(path.join(root, 'src/plaud-api-obsidian.ts'), 'utf8');

test('listFiles uses official Plaud Developer API with requestUrl-compatible call shape', async () => {
  let called = null;
  const client = createPlaudApiClient({
    apiDomain: PLAUD_DEVELOPER_API_DOMAIN,
    token: 'tok_123',
    request: async (req) => {
      called = req;
      return {
        status: 200,
        json: {
          data: [{id: 'f1', name: 'One', created_at: '2026-05-01T12:00:00.000Z', duration: 60000}],
          page: 1
        }
      };
    }
  });

  const files = await client.listFiles();
  assert.equal(files.length, 1);
  assert.equal(files[0].id, 'f1');
  assert.equal(files[0].file_id, 'f1');
  assert.equal(files[0].start_time, Date.parse('2026-05-01T12:00:00.000Z'));

  assert.equal(called.method, 'GET');
  assert.equal(called.url, `${PLAUD_DEVELOPER_API_DOMAIN}/open/third-party/files/?page=1&page_size=100`);
  assert.equal(called.headers.Authorization, 'Bearer tok_123');
  assert.equal(called.headers.Accept, 'application/json');
});

test('listFiles follows Plaud Developer API pagination', async () => {
  const calls = [];
  const firstPage = Array.from({length: 100}, (_, index) => ({id: `f${index + 1}`}));
  const client = createPlaudApiClient({
    apiDomain: PLAUD_DEVELOPER_API_DOMAIN,
    token: 'tok_123',
    request: async (req) => {
      calls.push(req.url);
      if (req.url.includes('page=1')) {
        return {status: 200, json: {data: firstPage, page: 1}};
      }

      return {status: 200, json: {data: [{id: 'f101'}], page: 2}};
    }
  });

  const files = await client.listFiles();
  assert.equal(files.length, 101);
  assert.equal(calls.length, 2);
  assert.match(calls[0], /page=1&page_size=100$/);
  assert.match(calls[1], /page=2&page_size=100$/);
});

test('getFileDetail uses official Plaud Developer API and normalizes detail fields', async () => {
  const client = createPlaudApiClient({
    apiDomain: PLAUD_DEVELOPER_API_DOMAIN,
    token: 'tok_123',
    request: async (req) => {
      assert.equal(req.url, `${PLAUD_DEVELOPER_API_DOMAIN}/open/third-party/files/file_99`);
      assert.equal(req.headers.Authorization, 'Bearer tok_123');
      return {
        status: 200,
        json: {
          id: 'file_99',
          name: 'Official Detail',
          start_at: '2026-05-01T12:00:00.000Z',
          duration: 60000,
          source_list: [],
          note_list: []
        }
      };
    }
  });

  const detail = await client.getFileDetail('file_99');
  assert.equal(detail.id, 'file_99');
  assert.equal(detail.file_id, 'file_99');
  assert.equal(detail.file_name, 'Official Detail');
  assert.equal(detail.start_time, Date.parse('2026-05-01T12:00:00.000Z'));
});

test('listFiles accepts legacy plaud data_file_list response shape', async () => {
  const client = createPlaudApiClient({
    apiDomain: PLAUD_DEVELOPER_API_DOMAIN,
    token: 'tok_123',
    request: async () => ({
      status: 200,
      json: {
        status: 0,
        msg: 'success',
        data_file_total: 1,
        data_file_list: [{id: 'legacy_1', is_trash: false}]
      }
    })
  });

  const files = await client.listFiles();
  assert.equal(files.length, 1);
  assert.equal(files[0].id, 'legacy_1');
});

test('getFileDetail accepts plaud data wrapper without status envelope', async () => {
  const client = createPlaudApiClient({
    apiDomain: PLAUD_DEVELOPER_API_DOMAIN,
    token: 'tok_123',
    request: async (req) => {
      assert.equal(req.url, `${PLAUD_DEVELOPER_API_DOMAIN}/open/third-party/files/file_legacy`);
      return {
        status: 200,
        json: {
          data: {
            file_id: 'file_legacy',
            file_name: 'Legacy Detail'
          }
        }
      };
    }
  });

  const detail = await client.getFileDetail('file_legacy');
  assert.equal(detail.id, 'file_legacy');
  assert.equal(detail.file_id, 'file_legacy');
  assert.equal(detail.file_name, 'Legacy Detail');
});

test('refreshes expired Plaud CLI tokens.json before making API requests', async () => {
  const calls = [];
  const savedTokens = [];
  const client = createPlaudApiClient({
    apiDomain: PLAUD_DEVELOPER_API_DOMAIN,
    token: JSON.stringify({
      access_token: 'expired_access',
      refresh_token: 'refresh_123',
      expires_at: Date.now() - 1000
    }),
    saveToken: async (token) => {
      savedTokens.push(JSON.parse(token));
    },
    request: async (req) => {
      calls.push(req);
      if (req.url === PLAUD_TOKEN_REFRESH_URL) {
        assert.equal(req.method, 'POST');
        assert.equal(req.body, 'refresh_token=refresh_123');
        return {
          status: 200,
          json: {
            access_token: 'fresh_access',
            refresh_token: 'refresh_456',
            expires_in: 3600
          }
        };
      }

      assert.equal(req.headers.Authorization, 'Bearer fresh_access');
      return {status: 200, json: {data: []}};
    }
  });

  const files = await client.listFiles();
  assert.deepEqual(files, []);
  assert.equal(calls.length, 2);
  assert.equal(savedTokens.length, 1);
  assert.equal(savedTokens[0].access_token, 'fresh_access');
  assert.equal(savedTokens[0].refresh_token, 'refresh_456');
  assert.equal(typeof savedTokens[0].expires_at, 'number');
});

test('refreshes Plaud CLI token JSON after a 401 and retries once', async () => {
  let fileAttempts = 0;
  let refreshCalls = 0;
  const client = createPlaudApiClient({
    apiDomain: PLAUD_DEVELOPER_API_DOMAIN,
    token: JSON.stringify({
      access_token: 'stale_access',
      refresh_token: 'refresh_123',
      expires_at: Date.now() + 3600000
    }),
    request: async (req) => {
      if (req.url === PLAUD_TOKEN_REFRESH_URL) {
        refreshCalls += 1;
        return {status: 200, json: {access_token: 'fresh_access', refresh_token: 'refresh_123'}};
      }

      fileAttempts += 1;
      if (fileAttempts === 1) {
        assert.equal(req.headers.Authorization, 'Bearer stale_access');
        return {status: 401, json: {detail: 'expired'}};
      }

      assert.equal(req.headers.Authorization, 'Bearer fresh_access');
      return {status: 200, json: {data: []}};
    }
  });

  await client.listFiles();
  assert.equal(fileAttempts, 2);
  assert.equal(refreshCalls, 1);
});

test('maps 401 to auth category', async () => {
  const client = createPlaudApiClient({
    apiDomain: PLAUD_DEVELOPER_API_DOMAIN,
    token: 'tok_123',
    request: async () => {
      const error = new Error('unauthorized');
      error.status = 401;
      throw error;
    }
  });

  await assert.rejects(
    () => client.listFiles(),
    (error) => error instanceof PlaudApiError && error.category === 'auth'
  );
});

test('maps 429 to rate_limit category', async () => {
  const client = createPlaudApiClient({
    apiDomain: PLAUD_DEVELOPER_API_DOMAIN,
    token: 'tok_123',
    request: async () => {
      const error = new Error('too many requests');
      error.status = 429;
      throw error;
    }
  });

  await assert.rejects(
    () => client.listFiles(),
    (error) => error instanceof PlaudApiError && error.category === 'rate_limit'
  );
});

test('maps 5xx to server category', async () => {
  const client = createPlaudApiClient({
    apiDomain: PLAUD_DEVELOPER_API_DOMAIN,
    token: 'tok_123',
    request: async () => {
      const error = new Error('server fail');
      error.status = 503;
      throw error;
    }
  });

  await assert.rejects(
    () => client.listFiles(),
    (error) => error instanceof PlaudApiError && error.category === 'server'
  );
});

test('maps invalid response shape to invalid_response category', async () => {
  const client = createPlaudApiClient({
    apiDomain: PLAUD_DEVELOPER_API_DOMAIN,
    token: 'tok_123',
    request: async () => ({status: 200, json: {unexpected: true}})
  });

  await assert.rejects(
    () => client.listFiles(),
    (error) => error instanceof PlaudApiError && error.category === 'invalid_response'
  );
});

test('maps network exception to network category', async () => {
  const client = createPlaudApiClient({
    apiDomain: PLAUD_DEVELOPER_API_DOMAIN,
    token: 'tok_123',
    request: async () => {
      throw new Error('socket hang up');
    }
  });

  await assert.rejects(
    () => client.listFiles(),
    (error) => error instanceof PlaudApiError && error.category === 'network'
  );
});

test('obsidian adapter uses requestUrl transport', () => {
  assert.match(obsidianAdapterSource, /requestUrl\(/);
});

test('normalizes configured token that already includes bearer prefix', async () => {
  let called = null;
  const client = createPlaudApiClient({
    apiDomain: PLAUD_DEVELOPER_API_DOMAIN,
    token: 'bearer tok_prefixed',
    request: async (req) => {
      called = req;
      return {status: 200, json: {data: [{id: 'f1'}]}};
    }
  });

  await client.listFiles();
  assert.equal(called.headers.Authorization, 'Bearer tok_prefixed');
});
