const REPO = 'https://api.github.com/repos/Chartedkey/Velvet';
const UPSTREAM_HEADERS = ['Content-Type', 'Content-Length'];

function response(message, status = 200) {
  return new Response(message, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

async function authorized(request, env) {
  const match = /^Bearer ([a-zA-Z0-9_-]{32,256})$/.exec(request.headers.get('Authorization') || '');
  const expected = env.VELVET_ACCESS_SHA256 || '';
  if (!match || !/^[0-9a-f]{64}$/.test(expected)) return false;
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(match[1])));
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
  let different = 0;
  for (let index = 0; index < hex.length; index++) different |= hex.charCodeAt(index) ^ expected.charCodeAt(index);
  return different === 0;
}

function gitHeaders(env, accept) {
  return {
    Accept: accept,
    Authorization: 'Bearer ' + env.VELVET_GITHUB_READ_TOKEN,
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'Velvet-Private-Updater',
  };
}

function assetRedirect(location) {
  if (!location) return null;
  try {
    const url = new URL(location);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      ['release-assets.githubusercontent.com', 'objects.githubusercontent.com'].includes(url.hostname) ? url : null;
  } catch {
    return null;
  }
}

async function asset(id, env, fetchImpl) {
  const result = await fetchImpl(REPO + '/releases/assets/' + id, {
    headers: gitHeaders(env, 'application/octet-stream'), redirect: 'manual',
  });
  if (result.status === 200) return result;
  const location = result.status === 302 ? assetRedirect(result.headers.get('Location')) : null;
  if (!location) return null;
  // The GitHub credential is scoped to the API host. The asset uses GitHub's signed URL.
  const download = await fetchImpl(location, { redirect: 'manual' });
  return download.status === 200 ? download : null;
}

function releaseAssets(release) {
  const installer = release.assets.filter(file => /^Velvet_[\w.+-]+_x64-setup\.exe$/i.test(file.name));
  if (installer.length !== 1) return [];
  return [installer[0], release.assets.find(file => file.name === installer[0].name + '.sig')];
}

async function manifest(channel, origin, env, fetchImpl) {
  const list = await fetchImpl(REPO + '/releases?per_page=50', {
    headers: gitHeaders(env, 'application/vnd.github+json'), redirect: 'manual',
  });
  if (list.status !== 200) return response('Update service unavailable', 502);
  const releases = await list.json();
  const candidate = releases.find(release => !release.draft
    && release.prerelease === (channel === 'test')
    && /^v\d+\.\d+\.\d+(?:-test\.[1-9]\d*)?$/.test(release.tag_name)
    && release.tag_name.includes('-test.') === (channel === 'test'));
  if (!candidate) return response(null, 204);
  const [installer, signed] = releaseAssets(candidate);
  if (!signed || !(Number.isSafeInteger(installer.id) && Number.isSafeInteger(signed.id)) || signed.size > 4096) {
    return response('Signed installer unavailable', 502);
  }
  const signatureResponse = await asset(signed.id, env, fetchImpl);
  if (!signatureResponse) return response('Missing release signature', 502);
  const signature = (await signatureResponse.text()).trim();
  if (signature.length > 4096 || !/^[A-Za-z0-9+/]+={0,2}$/.test(signature)) {
    return response('Invalid release signature', 502);
  }
  return Response.json({
    version: candidate.tag_name.slice(1), notes: candidate.body || '',
    pub_date: candidate.published_at,
    platforms: { 'windows-x86_64': { url: origin + '/assets/' + installer.id, signature } },
  }, { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function handle(request, env, fetchImpl = fetch) {
  if (request.method !== 'GET') return response('Method not allowed', 405);
  const url = new URL(request.url);
  if (url.protocol !== 'https:' || !await authorized(request, env)) return response('Unauthorized', 401);
  if (!env.VELVET_GITHUB_READ_TOKEN) return response('Update service unavailable', 503);
  const feed = /^\/(stable|test)\/windows-x86_64$/.exec(url.pathname);
  const download = /^\/assets\/([1-9]\d{0,14})$/.exec(url.pathname);
  try {
    if (feed) return await manifest(feed[1], url.origin, env, fetchImpl);
    if (download) {
      // Only serve installers belonging to a published release. IDs from drafts and
      // unrelated assets must never become readable through this endpoint.
      const releases = await fetchImpl(REPO + '/releases?per_page=50', {
        headers: gitHeaders(env, 'application/vnd.github+json'), redirect: 'manual',
      });
      if (releases.status !== 200) return response('Update service unavailable', 502);
      const visible = (await releases.json()).some(release =>
        !release.draft && releaseAssets(release).length === 2 &&
        releaseAssets(release)[1] && String(releaseAssets(release)[0].id) === download[1]);
      if (!visible) return response('Not found', 404);
      const result = await asset(download[1], env, fetchImpl);
      if (!result) return response('Asset unavailable', 502);
      const headers = new Headers({ 'Cache-Control': 'private, no-store' });
      for (const name of UPSTREAM_HEADERS) {
        const value = result.headers.get(name);
        if (value) headers.set(name, value);
      }
      return new Response(result.body, { headers });
    }
    return response('Not found', 404);
  } catch {
    return response('Update service unavailable', 502);
  }
}

export default { fetch: (request, env) => handle(request, env) };
