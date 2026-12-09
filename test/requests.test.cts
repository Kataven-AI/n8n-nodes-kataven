import { strict as assert } from 'assert';
import { describe, it } from 'node:test';

import { KatavenApi } from '../credentials/KatavenApi.credentials';
import {
	buildHookBody,
	buildOriginateBody,
	buildRequestOptions,
	hookFingerprint,
	normalizeBaseUrl,
} from '../nodes/shared/GenericFunctions';

describe('credentials', () => {
	const credential = new KatavenApi();

	it('sends the key as a Bearer token', () => {
		assert.equal(credential.authenticate.type, 'generic');
		assert.deepEqual(credential.authenticate.properties.headers, {
			Authorization: '=Bearer {{$credentials.apiKey}}',
		});
	});

	it('tests against GET /automations/me on the configured base URL', () => {
		assert.equal(credential.test.request.url, '/automations/me');
		assert.equal(credential.test.request.method, 'GET');
		assert.equal(credential.test.request.baseURL, '={{$credentials.baseUrl}}');
	});

	it('defaults the base URL and hides the key', () => {
		const baseUrl = credential.properties.find((p) => p.name === 'baseUrl');
		const apiKey = credential.properties.find((p) => p.name === 'apiKey');
		assert.equal(baseUrl?.default, 'https://api.kataven.ai/v1');
		assert.deepEqual(apiKey?.typeOptions, { password: true });
	});
});

describe('buildHookBody', () => {
	it('fills defaults: prod, every agent, no transcript, platform n8n', () => {
		assert.deepEqual(buildHookBody({ targetUrl: 'https://n8n.example.com/webhook/x', event: 'call.ended' }), {
			target_url: 'https://n8n.example.com/webhook/x',
			event: 'call.ended',
			environment: 'prod',
			platform: 'n8n',
			include_transcript: false,
		});
	});

	it('passes agent, environment and transcript through', () => {
		assert.deepEqual(
			buildHookBody({
				targetUrl: 'https://n8n.example.com/webhook/x',
				event: 'transfer',
				agentId: 'agent-1',
				environment: 'all',
				includeTranscript: true,
			}),
			{
				target_url: 'https://n8n.example.com/webhook/x',
				event: 'transfer',
				environment: 'all',
				platform: 'n8n',
				include_transcript: true,
				agent_id: 'agent-1',
			},
		);
	});

	it('fingerprint ignores key order but notices value changes', () => {
		const a = buildHookBody({ targetUrl: 'u', event: 'call.ended', agentId: 'x' });
		const b = { ...a };
		const reordered = Object.fromEntries(Object.entries(a).reverse());
		assert.equal(hookFingerprint(a), hookFingerprint(reordered));
		b.environment = 'stage';
		assert.notEqual(hookFingerprint(a), hookFingerprint(b));
	});
});

describe('buildOriginateBody', () => {
	it('maps to the API field names and trims', () => {
		assert.deepEqual(buildOriginateBody({ fromNumber: ' +14155550100', toNumber: '+14155550199 ', agentId: ' a-1 ' }), {
			from_number: '+14155550100',
			to_number: '+14155550199',
			agent_id: 'a-1',
		});
	});
});

describe('buildRequestOptions', () => {
	it('joins the base URL without double slashes and asks for JSON', () => {
		assert.deepEqual(buildRequestOptions('https://api.kataven.ai/v1/', 'GET', '/automations/agents'), {
			method: 'GET',
			url: 'https://api.kataven.ai/v1/automations/agents',
			headers: { Accept: 'application/json' },
			json: true,
		});
	});

	it('includes body and non-empty query strings only', () => {
		const options = buildRequestOptions('https://x/v1', 'POST', '/calls/originate', { a: 1 }, {});
		assert.deepEqual(options.body, { a: 1 });
		assert.equal(options.qs, undefined);
	});

	it('falls back to the public base URL', () => {
		assert.equal(normalizeBaseUrl(''), 'https://api.kataven.ai/v1');
		assert.equal(normalizeBaseUrl(undefined), 'https://api.kataven.ai/v1');
		assert.equal(normalizeBaseUrl(' https://stage.example.com/v1// '), 'https://stage.example.com/v1');
	});
});
