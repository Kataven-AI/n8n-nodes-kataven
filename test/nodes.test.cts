import { strict as assert } from 'assert';
import { createHmac } from 'crypto';
import { describe, it } from 'node:test';
import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	IWebhookFunctions,
} from 'n8n-workflow';

import { Kataven } from '../nodes/Kataven/Kataven.node';
import { KatavenTrigger } from '../nodes/KatavenTrigger/KatavenTrigger.node';

// Minimal stand-ins for the n8n runtime. Each fake records the HTTP calls the
// node makes and answers from a queue of canned responses.

interface Call {
	credential: string;
	options: IHttpRequestOptions;
}

function fakeHttp(responses: unknown[]) {
	const calls: Call[] = [];
	const httpRequestWithAuthentication = async (credential: string, options: IHttpRequestOptions) => {
		calls.push({ credential, options });
		if (responses.length === 0) throw new Error(`unexpected request ${options.method} ${options.url}`);
		const next = responses.shift();
		if (next instanceof Error) throw next;
		return next;
	};
	return { calls, httpRequestWithAuthentication };
}

const node = { id: 'n1', name: 'Kataven', type: 'test', typeVersion: 1, position: [0, 0], parameters: {} };

function hookContext(params: IDataObject, staticData: IDataObject, responses: unknown[], url = 'https://n8n.example.com/webhook/abc/webhook') {
	const http = fakeHttp(responses);
	const warnings: string[] = [];
	const ctx = {
		logger: { warn: (message: string) => warnings.push(message) },
		getNodeParameter: (name: string, fallback?: unknown) => (name in params ? params[name] : fallback),
		getNodeWebhookUrl: () => url,
		getWorkflowStaticData: () => staticData,
		getCredentials: async () => ({ apiKey: 'sk_live_test', baseUrl: 'https://api.kataven.ai/v1' }),
		getNode: () => node,
		helpers: { httpRequestWithAuthentication: http.httpRequestWithAuthentication },
	} as unknown as IHookFunctions;
	return { ctx, calls: http.calls, warnings };
}

const trigger = new KatavenTrigger();
const hooks = trigger.webhookMethods.default;

describe('KatavenTrigger webhook lifecycle', () => {
	const params = { event: 'call.analyzed', environment: 'stage', options: { agentId: 'agent-1', includeTranscript: true } };

	it('create subscribes the node webhook URL and stores id + signing secret', async () => {
		const staticData: IDataObject = {};
		const { ctx, calls } = hookContext(params, staticData, [{ id: 'hook-1', signing_secret: 'whsec_abc' }]);

		assert.equal(await hooks.create.call(ctx), true);
		assert.equal(calls.length, 1);
		assert.equal(calls[0].credential, 'katavenApi');
		assert.equal(calls[0].options.method, 'POST');
		assert.equal(calls[0].options.url, 'https://api.kataven.ai/v1/automations/hooks');
		assert.deepEqual(calls[0].options.body, {
			target_url: 'https://n8n.example.com/webhook/abc/webhook',
			event: 'call.analyzed',
			agent_id: 'agent-1',
			environment: 'stage',
			platform: 'n8n',
			include_transcript: true,
		});
		assert.equal(staticData.webhookId, 'hook-1');
		assert.equal(staticData.signingSecret, 'whsec_abc');
	});

	it('create fails loudly when Kataven returns no id', async () => {
		const { ctx } = hookContext(params, {}, [{}]);
		await assert.rejects(hooks.create.call(ctx), /subscription ID/);
	});

	it('checkExists is false with no stored subscription and makes no request', async () => {
		const { ctx, calls } = hookContext(params, {}, []);
		assert.equal(await hooks.checkExists.call(ctx), false);
		assert.equal(calls.length, 0);
	});

	it('checkExists is true when the stored subscription matches the parameters', async () => {
		const staticData: IDataObject = {};
		const setup = hookContext(params, staticData, [{ id: 'hook-1', signing_secret: 's' }]);
		await hooks.create.call(setup.ctx);

		const { ctx, calls } = hookContext(params, staticData, []);
		assert.equal(await hooks.checkExists.call(ctx), true);
		assert.equal(calls.length, 0);
	});

	it('checkExists replaces the subscription when parameters changed', async () => {
		const staticData: IDataObject = {};
		await hooks.create.call(hookContext(params, staticData, [{ id: 'hook-1', signing_secret: 's' }]).ctx);

		const { ctx, calls } = hookContext({ ...params, environment: 'prod' }, staticData, [{ statusCode: 204, body: '' }]);
		assert.equal(await hooks.checkExists.call(ctx), false);
		assert.equal(calls[0].options.method, 'DELETE');
		assert.equal(calls[0].options.url, 'https://api.kataven.ai/v1/automations/hooks/hook-1');
		assert.equal(staticData.webhookId, undefined);
	});

	it('checkExists leaves a subscription for a different webhook URL alone', async () => {
		const staticData: IDataObject = {};
		await hooks.create.call(hookContext(params, staticData, [{ id: 'hook-prod', signing_secret: 's' }]).ctx);

		const { ctx, calls } = hookContext(params, staticData, [], 'https://n8n.example.com/webhook-test/abc/webhook');
		assert.equal(await hooks.checkExists.call(ctx), false);
		assert.equal(calls.length, 0);
	});

	it('delete removes the subscription and clears static data; 404 counts as deleted', async () => {
		for (const statusCode of [204, 404]) {
			const staticData: IDataObject = { webhookId: 'hook-1', signingSecret: 's', fingerprint: 'f', targetUrl: 'u' };
			const { ctx, calls } = hookContext(params, staticData, [{ statusCode, body: '' }]);
			assert.equal(await hooks.delete.call(ctx), true);
			assert.equal(calls[0].options.method, 'DELETE');
			assert.equal(calls[0].options.returnFullResponse, true);
			assert.deepEqual(staticData, {});
		}
	});

	it('delete reports failure on a server error and keeps the id', async () => {
		const staticData: IDataObject = { webhookId: 'hook-1' };
		const { ctx, warnings } = hookContext(params, staticData, [{ statusCode: 500, body: { error: 'internal', message: 'x' } }]);
		assert.equal(await hooks.delete.call(ctx), false);
		assert.equal(staticData.webhookId, 'hook-1');
		assert.equal(warnings.length, 1);
	});
});

describe('KatavenTrigger description', () => {
	const properties = trigger.description.properties;

	it('offers every Kataven event, including Call Outcome Saved', () => {
		const event = properties.find((p) => p.name === 'event');
		assert.deepEqual(
			(event?.options as Array<{ value: string }>).map((o) => o.value).sort(),
			['call.analyzed', 'call.ended', 'call.outcome', 'call.started', 'transfer', 'voicemail'],
		);
	});

	it('keeps the agent filter under Options and the Calls filter required', () => {
		assert.equal(properties.find((p) => p.name === 'agentId'), undefined);
		const options = properties.find((p) => p.name === 'options');
		const agent = (options?.options as Array<{ name: string; default: unknown }>).find((o) => o.name === 'agentId');
		assert.equal(agent?.default, '');
		assert.equal(properties.find((p) => p.name === 'environment')?.required, true);
	});

	it('labels the environment filter in plain words', () => {
		const env = properties.find((p) => p.name === 'environment');
		assert.equal(env?.displayName, 'Calls');
		assert.deepEqual(env?.options, [
			{ name: 'Live Calls', value: 'prod' },
			{ name: 'Test Calls', value: 'stage' },
			{ name: 'Both', value: 'all' },
		]);
	});
});

describe('KatavenTrigger.webhook', () => {
	const secret = 'whsec_abc';
	const envelope = { id: 'evt_1', event: 'call.ended', data: { call: { id: 'c1' } } };
	const raw = JSON.stringify(envelope);

	function webhookContext(headers: IDataObject, body: IDataObject, rawBody: string, options: IDataObject = {}, event = 'call.ended') {
		const response = { statusCode: 0, payload: undefined as unknown };
		const res = {
			status(code: number) {
				response.statusCode = code;
				return res;
			},
			json(payload: unknown) {
				response.payload = payload;
				return res;
			},
		};
		const params: IDataObject = { event, options };
		const ctx = {
			getRequestObject: () => ({ headers, rawBody: Buffer.from(rawBody), body }),
			getResponseObject: () => res,
			getBodyData: () => body,
			getNodeParameter: (name: string, fallback?: unknown) => (name in params ? params[name] : fallback),
			getWorkflowStaticData: () => ({ webhookId: 'hook-1', signingSecret: secret }),
			helpers: { returnJsonArray: (data: IDataObject) => [{ json: data }] },
		} as unknown as IWebhookFunctions;
		return { ctx, response };
	}

	const signed = (ts: number, body: string, key = secret) => ({
		'x-kataven-signature': `t=${ts},v1=${createHmac('sha256', key).update(`${ts}.${body}`).digest('hex')}`,
	});
	const now = () => Math.floor(Date.now() / 1000);

	it('emits the envelope when the signature is valid', async () => {
		const { ctx } = webhookContext(signed(now(), raw), envelope, raw);
		const result = await trigger.webhook.call(ctx);
		assert.deepEqual(result.workflowData, [[{ json: envelope }]]);
	});

	it('answers 401 (never 410) for a bad signature', async () => {
		const { ctx, response } = webhookContext(signed(now(), raw, 'whsec_wrong'), envelope, raw);
		const result = await trigger.webhook.call(ctx);
		assert.deepEqual(result, { noWebhookResponse: true });
		assert.equal(response.statusCode, 401);
	});

	it('answers 401 for a stale timestamp', async () => {
		const { ctx, response } = webhookContext(signed(now() - 600, raw), envelope, raw);
		await trigger.webhook.call(ctx);
		assert.equal(response.statusCode, 401);
	});

	it('skips verification when the option is off', async () => {
		const { ctx } = webhookContext({}, envelope, raw, { verifySignature: false });
		const result = await trigger.webhook.call(ctx);
		assert.equal(result.workflowData?.length, 1);
	});

	it('emits a call.outcome envelope for a Call Outcome Saved trigger', async () => {
		const outcome = {
			id: 'evt_2',
			event: 'call.outcome',
			data: { call: { id: 'c1' }, outcome: { outcome: 'callback_requested', callback_at: '2026-12-08T11:30:00Z', revision: 1 } },
		};
		const outcomeRaw = JSON.stringify(outcome);
		const { ctx } = webhookContext(signed(now(), outcomeRaw), outcome, outcomeRaw, {}, 'call.outcome');
		const result = await trigger.webhook.call(ctx);
		assert.deepEqual(result.workflowData, [[{ json: outcome }]]);
	});

	it('ignores events this trigger did not ask for', async () => {
		const other = { ...envelope, event: 'transfer' };
		const otherRaw = JSON.stringify(other);
		const { ctx } = webhookContext(signed(now(), otherRaw), other, otherRaw);
		assert.deepEqual(await trigger.webhook.call(ctx), {});
	});
});

describe('Kataven node', () => {
	const kataven = new Kataven();

	function executeContext(params: IDataObject, responses: unknown[], continueOnFail = false) {
		const http = fakeHttp(responses);
		const ctx = {
			getInputData: () => [{ json: {} }],
			getNodeParameter: (name: string, _i?: number, fallback?: unknown) => (name in params ? params[name] : fallback),
			getCredentials: async () => ({ apiKey: 'sk_live_test', baseUrl: 'https://api.kataven.ai/v1' }),
			getNode: () => node,
			continueOnFail: () => continueOnFail,
			helpers: {
				httpRequestWithAuthentication: http.httpRequestWithAuthentication,
				returnJsonArray: (data: IDataObject | IDataObject[]) => (Array.isArray(data) ? data : [data]).map((json) => ({ json })),
				constructExecutionMetaData: (items: Array<{ json: IDataObject }>, meta: { itemData: { item: number } }) =>
					items.map((item) => ({ ...item, pairedItem: meta.itemData })),
			},
		} as unknown as IExecuteFunctions;
		return { ctx, calls: http.calls };
	}

	it('starts an outbound call', async () => {
		const { ctx, calls } = executeContext(
			{ resource: 'call', operation: 'startOutbound', fromNumber: '+14155550100', toNumber: '+14155550199', agentId: 'a-1' },
			[{ session_id: 's-1', provider: 'twilio' }],
		);
		const [out] = await kataven.execute.call(ctx);
		assert.equal(calls[0].options.method, 'POST');
		assert.equal(calls[0].options.url, 'https://api.kataven.ai/v1/calls/originate');
		assert.deepEqual(calls[0].options.body, { from_number: '+14155550100', to_number: '+14155550199', agent_id: 'a-1' });
		assert.deepEqual(out, [{ json: { session_id: 's-1', provider: 'twilio' }, pairedItem: { item: 0 } }]);
	});

	it('gets a call by id', async () => {
		const { ctx, calls } = executeContext({ resource: 'call', operation: 'get', callId: ' c 1 ' }, [{ call: { id: 'c 1' }, analysis: null }]);
		const [out] = await kataven.execute.call(ctx);
		assert.equal(calls[0].options.method, 'GET');
		assert.equal(calls[0].options.url, 'https://api.kataven.ai/v1/automations/calls/c%201');
		assert.deepEqual(out[0].json, { call: { id: 'c 1' }, analysis: null });
	});

	it('lists agents as one item each', async () => {
		const { ctx } = executeContext({ resource: 'agent', operation: 'getAll', returnAll: true }, [
			{ items: [{ id: 'a-1', name: 'Front desk' }, { id: 'a-2', name: 'Sales' }] },
		]);
		const [out] = await kataven.execute.call(ctx);
		assert.deepEqual(out.map((item) => item.json.name), ['Front desk', 'Sales']);
	});

	it('trims the agent list to Limit unless Return All is on', async () => {
		const items = [{ id: 'a-1', name: 'Front desk' }, { id: 'a-2', name: 'Sales' }, { id: 'a-3', name: 'Support' }];
		const limited = executeContext({ resource: 'agent', operation: 'getAll', returnAll: false, limit: 2 }, [{ items }]);
		const [out] = await kataven.execute.call(limited.ctx);
		assert.deepEqual(out.map((item) => item.json.id), ['a-1', 'a-2']);
	});

	it('returns the error as data when Continue On Fail is on', async () => {
		const { ctx } = executeContext({ resource: 'call', operation: 'get', callId: 'x' }, [new Error('No such call.')], true);
		const [out] = await kataven.execute.call(ctx);
		assert.deepEqual(out, [{ json: { error: 'No such call.' }, pairedItem: { item: 0 } }]);
	});

	it('loads agent and phone number options', async () => {
		const http = fakeHttp([
			{ items: [{ id: 'a-1', name: 'Front desk' }] },
			{ items: [{ number: '+14155550100', label: '+14155550100 (Front desk)' }, { number: '+14155550101', label: '+14155550101' }] },
		]);
		const ctx = {
			getCredentials: async () => ({ apiKey: 'k', baseUrl: '' }),
			helpers: { httpRequestWithAuthentication: http.httpRequestWithAuthentication },
		} as unknown as ILoadOptionsFunctions;
		assert.deepEqual(await kataven.methods.loadOptions.getAgents.call(ctx), [{ name: 'Front desk', value: 'a-1' }]);
		assert.deepEqual(await kataven.methods.loadOptions.getPhoneNumbers.call(ctx), [
			{ name: '+14155550100 (Front desk)', value: '+14155550100' },
			{ name: '+14155550101', value: '+14155550101' },
		]);
		assert.equal(http.calls[0].options.url, 'https://api.kataven.ai/v1/automations/agents');
		assert.equal(http.calls[1].options.url, 'https://api.kataven.ai/v1/automations/phone-numbers');
	});
});
