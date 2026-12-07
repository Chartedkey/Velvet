import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { handle } from './worker.mjs';

const token = 'example-test-access-code-0000000000';
const env = { VELVET_ACCESS_SHA256: createHash('sha256').update(token).digest('hex'),
  VELVET_GITHUB_READ_TOKEN: 'synthetic-upstream' };
const request = (path, code = token) => new Request('https://updates.example.org' + path,
  { headers: { Authorization: 'Bearer ' + code } });
const installer = (id, version) => ({ id, name: `Velvet_${version}_x64-setup.exe`, size: 50 });
const signature = pkg => ({ id: pkg.id + 1, name: pkg.name + '.sig', size: 4 });
const stable = installer(100, '0.1.1');
const preview = installer(200, '0.1.2-test.1');
const release = (tag_name, pkg, prerelease = false, draft = false) => ({
  tag_name, draft, prerelease, assets: [pkg, signature(pkg)], body: 'Notes', published_at: '2026-12-08T00:00:00Z',
});
const releases = [release('v0.1.2-test.1', preview, true), release('v0.1.1', stable),
  release('v9.0.0', installer(300, '9.0.0'), false, true)];

test('rejects unauthorized requests before accessing releases', async () => {
  const denied = await handle(request('/stable/windows-x86_64', 'wrong'), env, () => assert.fail('upstream contacted'));
  assert.equal(denied.status, 401);
});

test('advertises signed installers for separate stable and test channels', async () => {
  const mock = async (url, opts) => {
    assert.equal(opts.headers.Authorization, 'Bearer synthetic-upstream');
    return String(url).includes('/assets/') ? new Response('dGVzdA==') : Response.json(releases);
  };
  for (const [channel, id, version] of [['stable', 100, '0.1.1'], ['test', 200, '0.1.2-test.1']]) {
    const result = await handle(request('/' + channel + '/windows-x86_64'), env, mock);
    const feed = await result.json();
    assert.equal(feed.version, version);
    assert.deepEqual(feed.platforms['windows-x86_64'], { url: 'https://updates.example.org/assets/' + id, signature: 'dGVzdA==' });
  }
});

test('streams only published packages and strips credentials on asset redirects', async () => {
  const mock = async (url, opts) => {
    if (String(url).startsWith('https://release-assets.githubusercontent.com/')) {
      assert.equal(opts.headers, undefined);
      return new Response('asset');
    }
    if (String(url).includes('/assets/100')) {
      return new Response(null, { status: 302, headers: { Location: 'https://release-assets.githubusercontent.com/asset?signature=temporary' } });
    }
    assert.ok(String(url).includes('/releases?per_page'));
    return Response.json(releases);
  };
  assert.equal(await (await handle(request('/assets/100'), env, mock)).text(), 'asset');
  assert.equal((await handle(request('/assets/300'), env, mock)).status, 404);
});

test('fails closed for missing signatures, unsafe redirects and GitHub outage', async () => {
  const missing = await handle(request('/stable/windows-x86_64'), env,
    async () => Response.json([{ ...releases[1], assets: [stable] }]));
  assert.equal(missing.status, 502);
  const unsafe = await handle(request('/assets/100'), env, async url => {
    if (String(url).includes('/assets/')) {
      return new Response(null, { status: 302, headers: { Location: 'https://other.example.org' } });
    }
    assert.ok(String(url).includes('/releases?'));
    return Response.json(releases);
  });
  assert.equal(unsafe.status, 502);
  const unavailable = await handle(request('/stable/windows-x86_64'), env, async () => { throw new Error('offline'); });
  assert.equal(unavailable.status, 502);
});
