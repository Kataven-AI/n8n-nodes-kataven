import type {
	IDataObject,
	IExecuteFunctions,
	IHookFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	ILoadOptionsFunctions,
	INodePropertyOptions,
	IWebhookFunctions,
} from 'n8n-workflow';

export const CREDENTIAL_NAME = 'katavenApi';
export const DEFAULT_BASE_URL = 'https://api.kataven.ai/v1';
export const PLATFORM = 'n8n';

export type KatavenEvent = 'call.started' | 'call.ended' | 'call.analyzed' | 'transfer' | 'voicemail' | 'call.outcome';
export type KatavenEnvironment = 'prod' | 'stage' | 'all';

export const EVENT_OPTIONS: Array<{ name: string; value: KatavenEvent; description: string }> = [
	{ name: 'Call Analyzed', value: 'call.analyzed', description: 'Analysis is ready: outcome, sentiment, topic, tags, summary and extracted fields' },
	{ name: 'Call Ended', value: 'call.ended', description: 'A call with a Kataven agent ended' },
	{
		name: 'Call Outcome Saved',
		value: 'call.outcome',
		description: 'The agent saved how the call went: outcome, callback time, a short note and your extra details',
	},
	{ name: 'Call Started', value: 'call.started', description: 'A Kataven agent started a call' },
	{ name: 'Call Transferred', value: 'transfer', description: 'An agent transferred a call to a person or another number' },
	{ name: 'Voicemail Detected', value: 'voicemail', description: 'An outbound call reached voicemail' },
];

/**
 * The API's `environment` values are legacy names: prod = live calls, stage =
 * test calls (the in-app tester, test runs, numbers pinned to a version).
 * People only see the plain labels.
 */
export const ENVIRONMENT_OPTIONS: Array<{ name: string; value: KatavenEnvironment }> = [
	{ name: 'Live Calls', value: 'prod' },
	{ name: 'Test Calls', value: 'stage' },
	{ name: 'Both', value: 'all' },
];

type KatavenContext = IExecuteFunctions | IHookFunctions | ILoadOptionsFunctions | IWebhookFunctions;

export function normalizeBaseUrl(value: unknown): string {
	const raw = typeof value === 'string' && value.trim() !== '' ? value.trim() : DEFAULT_BASE_URL;
	return raw.replace(/\/+$/, '');
}

export interface HookBodyInput {
	targetUrl: string;
	event: KatavenEvent;
	agentId?: string;
	environment?: KatavenEnvironment | '';
	includeTranscript?: boolean;
}

/** Body for POST /automations/hooks. */
export function buildHookBody(input: HookBodyInput): IDataObject {
	const body: IDataObject = {
		target_url: input.targetUrl,
		event: input.event,
		environment: input.environment || 'prod',
		platform: PLATFORM,
		include_transcript: input.includeTranscript === true,
	};
	if (input.agentId) body.agent_id = input.agentId;
	return body;
}

/** Stable fingerprint of a subscription, used to notice parameter changes. */
export function hookFingerprint(body: IDataObject): string {
	const keys = Object.keys(body).sort();
	return JSON.stringify(keys.map((key) => [key, body[key]]));
}

export interface OriginateInput {
	fromNumber: string;
	toNumber: string;
	agentId: string;
}

/** Body for POST /calls/originate. */
export function buildOriginateBody(input: OriginateInput): IDataObject {
	return {
		from_number: input.fromNumber.trim(),
		to_number: input.toNumber.trim(),
		agent_id: input.agentId.trim(),
	};
}

export function buildRequestOptions(
	baseUrl: string,
	method: IHttpRequestMethods,
	path: string,
	body?: IDataObject,
	qs?: IDataObject,
): IHttpRequestOptions {
	const options: IHttpRequestOptions = {
		method,
		url: `${normalizeBaseUrl(baseUrl)}${path}`,
		headers: { Accept: 'application/json' },
		json: true,
	};
	if (body !== undefined) options.body = body;
	if (qs !== undefined && Object.keys(qs).length > 0) options.qs = qs;
	return options;
}

async function baseUrlFor(ctx: KatavenContext): Promise<string> {
	const credentials = await ctx.getCredentials(CREDENTIAL_NAME);
	return normalizeBaseUrl(credentials.baseUrl);
}

/** Authenticated request to the Kataven API; throws on HTTP errors. */
export async function katavenApiRequest(
	this: KatavenContext,
	method: IHttpRequestMethods,
	path: string,
	body?: IDataObject,
	qs?: IDataObject,
): Promise<IDataObject> {
	const options = buildRequestOptions(await baseUrlFor(this), method, path, body, qs);
	return (await this.helpers.httpRequestWithAuthentication.call(this, CREDENTIAL_NAME, options)) as IDataObject;
}

/** Same as katavenApiRequest, but returns the status instead of throwing. */
export async function katavenApiRequestFull(
	this: KatavenContext,
	method: IHttpRequestMethods,
	path: string,
	body?: IDataObject,
): Promise<{ statusCode: number; body: unknown }> {
	const options = buildRequestOptions(await baseUrlFor(this), method, path, body);
	options.returnFullResponse = true;
	options.ignoreHttpStatusErrors = true;
	const response = (await this.helpers.httpRequestWithAuthentication.call(this, CREDENTIAL_NAME, options)) as IDataObject;
	return { statusCode: Number(response.statusCode), body: response.body };
}

export async function getAgents(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const response = (await katavenApiRequest.call(this, 'GET', '/automations/agents')) as IDataObject;
	const items = (response.items as IDataObject[] | undefined) ?? [];
	return items.map((agent) => ({ name: String(agent.name ?? agent.id), value: String(agent.id) }));
}

export async function getAgentsOrAny(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	return [{ name: 'Any Agent', value: '' }, ...(await getAgents.call(this))];
}

export async function getPhoneNumbers(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
	const response = (await katavenApiRequest.call(this, 'GET', '/automations/phone-numbers')) as IDataObject;
	const items = (response.items as IDataObject[] | undefined) ?? [];
	// The API's label already reads "+14155550100 (Front desk)": the number,
	// then the agent it answers for.
	return items.map((item) => ({
		name: item.label ? String(item.label) : String(item.number),
		value: String(item.number),
	}));
}
