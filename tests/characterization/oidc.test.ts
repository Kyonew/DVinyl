import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import { backendFor } from './backend';
import { App, startApp } from './sandbox';
import { Client } from './client';
import { ADMIN, exportInstance, login, setupAdmin } from './fixtures';

const backend = backendFor('oidc');

interface Identity { sub: string; email: string; email_verified: boolean }

/** An identity provider of one user at a time: whoever `identity` says is signing in. */
async function startProvider() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const provider = { identity: { sub: '', email: '', email_verified: true } as Identity, issuer: '', nonce: '', stop: () => { server.close(); server.closeAllConnections(); } };
  const server = http.createServer((req, res) => {
    const now = Math.floor(Date.now() / 1000);
    let body: any = {};
    if (req.url === '/.well-known/openid-configuration') {
      body = {
        issuer: provider.issuer, authorization_endpoint: `${provider.issuer}/authorize`, token_endpoint: `${provider.issuer}/token`,
        jwks_uri: `${provider.issuer}/jwks`, response_types_supported: ['code'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['RS256']
      };
    } else if (req.url === '/jwks') {
      body = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'k', alg: 'RS256', use: 'sig' }] };
    } else if (req.url === '/token') {
      const signed = `${encode({ alg: 'RS256', kid: 'k' })}.${encode({ iss: provider.issuer, aud: 'dvinyl', iat: now, exp: now + 300, nonce: provider.nonce, ...provider.identity })}`;
      body = { access_token: 'token', token_type: 'Bearer', id_token: `${signed}.${crypto.sign('sha256', Buffer.from(signed), privateKey).toString('base64url')}` };
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(body));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  provider.issuer = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  return provider;
}

// A token is dated to the second and refused when older than the account's last change.
const tick = () => new Promise(resolve => setTimeout(resolve, 1100));

for (const localLogin of [true, false]) {
  describe(`SSO sign-up with password sign-in ${localLogin ? 'on' : 'off'}`, { skip: !backend }, () => {
    let app: App;
    let admin: Client;
    let provider: Awaited<ReturnType<typeof startProvider>>;

    const byEmailWith = async (client: Client, email: string) => (await exportInstance(client)).users.filter((u: any) => u.email === email);
    const byEmail = (email: string) => byEmailWith(admin, email);
    /** Goes through the provider and back, from the login page or from a signed-in account. */
    const sso = async (client: Client, identity: Identity, from = '/login/oidc') => {
      provider.identity = identity;
      const target = new URL((await client.get(from)).location!);
      provider.nonce = target.searchParams.get('nonce')!;
      return client.get(`/login/oidc/callback?code=x&state=${encodeURIComponent(target.searchParams.get('state')!)}`);
    };
    before(async () => {
      provider = await startProvider();
      app = await startApp(backend!, {
        OIDC_ISSUER_URL: provider.issuer, OIDC_CLIENT_ID: 'dvinyl', OIDC_CLIENT_SECRET: 'secret',
        OIDC_REDIRECT_URI: 'http://127.0.0.1/login/oidc/callback', OIDC_ALLOW_INSECURE: 'true', OIDC_ALLOW_SIGNUP: 'true',
        ...(localLogin ? {} : { OIDC_DISABLE_LOCAL_LOGIN: 'true' })
      });
      admin = await setupAdmin(app);
    });
    after(async () => { await app?.stop(); provider?.stop(); });

    it('creates an account for an address nobody has, and finds it again', async () => {
      const identity = { sub: 'new', email: 'new@example.test', email_verified: false };
      for (let visit = 0; visit < 2; visit++) {
        const client = app.client();
        assert.equal((await sso(client, identity)).location, '/');
        assert.equal((await client.get('/settings')).status, 200);
      }
      assert.equal((await byEmail('new@example.test')).length, 1);
    });

    it('never links on an address the provider has not verified', async () => {
      const client = app.client();
      assert.equal((await sso(client, { sub: 'fake', email: ADMIN.email, email_verified: false })).location, '/login?error=oidc_forbidden');
      assert.equal((await byEmail(ADMIN.email))[0].oidc?.sub, undefined);
    });

    if (localLogin) {
      it('does not hand someone the account another person made with their address', async () => {
        await admin.postForm('/admin/members/invite-links/create', { role: 'viewer', days: 7 });
        const token = (await admin.get('/admin')).text.match(/\/join\/([0-9a-f]{48})"/)![1];
        const attacker = app.client();
        const joined = await attacker.postForm(`/join/${token}`, { username: 'attacker', email: 'Victim@example.test', password: 'secret1', password_confirm: 'secret1' });
        assert.equal(joined.location, '/');

        const victim = app.client();
        const identity = { sub: 'victim', email: 'victim@example.test', email_verified: true };
        const reply = await sso(victim, identity);
        assert.equal(reply.location, '/login?error=oidc_account_exists');
        assert.match((await victim.get(reply.location!)).text, /An account already uses this email/);
        assert.equal((await victim.get('/settings')).location, '/login', 'nobody is signed in');
        const [account] = await byEmail('victim@example.test');
        assert.equal(account.oidc?.sub, undefined);

        // The admin is told before a reset that it unlinks SSO, as a line of its own.
        for (const page of ['/admin', '/admin/instance']) {
          assert.match((await admin.get(page)).text, /confirm\(&#34;Reset password for attacker\?\\n\\nThe account&#39;s SSO link will also be removed/, page);
        }

        // Even with an identity of their own linked to it, they are out once an admin
        // resets the password, by either of the two ways.
        const own = { sub: 'attacker', email: 'attacker@example.test', email_verified: true };
        assert.equal((await sso(attacker, own, '/settings/oidc/link')).location, '/settings?oidc=linked');
        assert.equal((await byEmail('victim@example.test'))[0].oidc.sub, 'attacker');
        for (const reset of ['/admin/members/reset-password', '/admin/reset-password']) {
          await tick();
          const page = await admin.postForm(reset, { userId: String(account._id) });
          const password = page.text.match(/<code class="text-xl[^"]*">([^<]+)<\/code>/)![1]!
            .replace(/&(amp|lt|gt|#34|#39);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', '#34': '"', '#39': "'" } as Record<string, string>)[e]!);
          await tick();
          assert.equal((await attacker.get('/settings')).location, '/login');
          assert.equal((await byEmail('victim@example.test'))[0].oidc?.sub, undefined, reset);
          assert.equal((await app.client().postJson('/login', { email: 'victim@example.test', password: 'secret1' })).status, 400);
          const owner = await login(app, 'victim@example.test', password);
          // Linked again, for the second way to have something to undo.
          assert.equal((await sso(owner, identity, '/settings/oidc/link')).location, '/settings?oidc=linked');
        }
        const back = app.client();
        assert.equal((await sso(back, identity)).location, '/');
        await sso(app.client(), own);
        assert.equal((await byEmail('victim@example.test'))[0].oidc.sub, 'victim', 'theirs opens another account');
      });

      it('lets the owner of an account link it from the settings, then sign in with either', async () => {
        const identity = { sub: 'admin', email: ADMIN.email, email_verified: true };
        assert.equal((await sso(app.client(), identity)).location, '/login?error=oidc_account_exists');
        assert.equal((await sso(admin, identity, '/settings/oidc/link')).location, '/settings?oidc=linked');
        const client = app.client();
        assert.equal((await sso(client, identity)).location, '/');
        assert.equal((await client.get('/admin/instance')).status, 200);
        assert.equal((await app.client().postJson('/login', { email: ADMIN.email, password: ADMIN.password })).status, 200);
      });

      it('still links an account that has no password, which nobody could sign in to otherwise', async () => {
        assert.equal((await sso(app.client(), { sub: 'new-again', email: 'new@example.test', email_verified: true })).location, '/');
        const [account] = await byEmail('new@example.test');
        assert.equal(account.oidc.sub, 'new-again');
      });
    } else {
      it('links an existing account, and ends the sessions opened before', async () => {
        await tick();
        const client = app.client();
        assert.equal((await sso(client, { sub: 'admin', email: ADMIN.email, email_verified: true })).location, '/');
        assert.equal((await client.get('/admin/instance')).status, 200, 'the session just opened works');
        assert.equal((await admin.get('/admin/instance')).location, '/login', 'the older one is over');
        assert.equal((await app.client().postJson('/login', { email: ADMIN.email, password: ADMIN.password })).status, 403);

        // A reset leaves the identity: it is the only way in here.
        const instance = (await client.get('/admin/instance')).text;
        assert.match(instance, /Reset password for/);
        assert.doesNotMatch(instance, /SSO link will also be removed/);
        await tick();
        const [account] = await byEmailWith(client, ADMIN.email);
        assert.equal((await client.postForm('/admin/reset-password', { userId: String(account._id) })).status, 200);
        await tick();
        const again = app.client();
        assert.equal((await sso(again, { sub: 'admin', email: ADMIN.email, email_verified: true })).location, '/');
        assert.equal((await again.get('/admin/instance')).status, 200);
      });
    }
  });
}
