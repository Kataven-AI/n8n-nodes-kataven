import {
	NodeApiError,
	NodeConnectionTypes,
	type IDataObject,
	type IHookFunctions,
	type INodeType,
	type INodeTypeDescription,
	type IWebhookFunctions,
	type IWebhookResponseData,
	type JsonObject,
} from 'n8n-workflow';

import {
	buildHookBody,
	ENVIRONMENT_OPTIONS,
	EVENT_OPTIONS,
	getAgentsOrAny,
	hookFingerprint,
	katavenApiRequest,
	katavenApiRequestFull,
	type KatavenEnvironment,
	type KatavenEvent,
} from '../shared/GenericFunctions';
import { verifySignature } from '../shared/signature';

function currentHookBody(ctx: IHookFunctions): IDataObject {
	const options = ctx.getNodeParameter('options', {}) as IDataObject;
	return buildHookBody({
		targetUrl: ctx.getNodeWebhookUrl('default') as string,
		event: ctx.getNodeParameter('event') as KatavenEvent,
		agentId: typeof options.agentId === 'string' && options.agentId !== '' ? options.agentId : undefined,
		environment: (ctx.getNodeParameter('environment', 'prod') as KatavenEnvironment) || 'prod',
		includeTranscript: options.includeTranscript === true,
	});
}

function clearStoredHook(webhookData: IDataObject): void {
	delete webhookData.webhookId;
	delete webhookData.signingSecret;
	delete webhookData.fingerprint;
	delete webhookData.targetUrl;
}

async function deleteHook(ctx: IHookFunctions, id: string): Promise<void> {
	const response = await katavenApiRequestFull.call(ctx, 'DELETE', `/automations/hooks/${encodeURIComponent(id)}`);
	// 404: already gone, which is what we want.
	if (response.statusCode >= 400 && response.statusCode !== 404) {
		throw new NodeApiError(ctx.getNode(), (response.body ?? {}) as JsonObject, {
			httpCode: String(response.statusCode),
			message: 'Kataven did not delete the webhook subscription',
		});
	}
}

export class KatavenTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Kataven Trigger',
		name: 'katavenTrigger',
		icon: { light: 'file:../../icons/kataven.svg', dark: 'file:../../icons/kataven.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: '={{$parameter["event"]}}',
		description: 'Starts the workflow when a Kataven call event happens',
		defaults: {
			name: 'Kataven Trigger',
		},
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'katavenApi',
				required: true,
			},
		],
		webhooks: [
			{
				name: 'default',
				httpMethod: 'POST',
				responseMode: 'onReceived',
				path: 'webhook',
			},
		],
		properties: [
			{
				displayName: 'Event',
				name: 'event',
				type: 'options',
				required: true,
				default: 'call.ended',
				options: EVENT_OPTIONS,
			},
			{
				displayName: 'Calls',
				name: 'environment',
				type: 'options',
				required: true,
				default: 'prod',
				options: ENVIRONMENT_OPTIONS,
				description:
					'Which calls to listen to: live calls with your callers, test calls (the in-app tester, test runs, numbers pinned to a version), or both',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				options: [
					{
						displayName: 'Agent Name or ID',
						name: 'agentId',
						type: 'options',
						typeOptions: { loadOptionsMethod: 'getAgentsOrAny' },
						default: '',
						description:
							'Only fire for calls handled by this agent (any agent when not set). Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
					},
					{
						displayName: 'Include Transcript',
						name: 'includeTranscript',
						type: 'boolean',
						default: false,
						description: 'Whether to attach the full transcript to each event. Transcripts can contain personal data.',
					},
					{
						displayName: 'Verify Signature',
						name: 'verifySignature',
						type: 'boolean',
						default: true,
						description:
							'Whether to reject deliveries whose X-Kataven-Signature does not match the signing secret Kataven returned when this trigger subscribed',
					},
				],
			},
		],
	};

	methods = {
		loadOptions: {
			getAgentsOrAny,
		},
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const webhookData = this.getWorkflowStaticData('node');
				if (typeof webhookData.webhookId !== 'string' || webhookData.webhookId === '') return false;

				const body = currentHookBody(this);
				if (webhookData.targetUrl !== body.target_url) {
					// A different webhook URL (n8n test URL vs production URL). Do not
					// touch the other subscription; create one for this URL.
					return false;
				}
				if (webhookData.fingerprint === hookFingerprint(body)) return true;

				// Same URL, changed event/agent/environment/options: replace it.
				await deleteHook(this, webhookData.webhookId);
				clearStoredHook(webhookData);
				return false;
			},

			async create(this: IHookFunctions): Promise<boolean> {
				const body = currentHookBody(this);
				const response = (await katavenApiRequest.call(this, 'POST', '/automations/hooks', body)) as IDataObject;
				if (typeof response?.id !== 'string' || response.id === '') {
					throw new NodeApiError(this.getNode(), (response ?? {}) as JsonObject, {
						message: 'Kataven did not return a webhook subscription ID',
					});
				}
				const webhookData = this.getWorkflowStaticData('node');
				webhookData.webhookId = response.id;
				webhookData.signingSecret = typeof response.signing_secret === 'string' ? response.signing_secret : undefined;
				webhookData.fingerprint = hookFingerprint(body);
				webhookData.targetUrl = body.target_url;
				return true;
			},

			async delete(this: IHookFunctions): Promise<boolean> {
				const webhookData = this.getWorkflowStaticData('node');
				if (typeof webhookData.webhookId === 'string' && webhookData.webhookId !== '') {
					try {
						await deleteHook(this, webhookData.webhookId);
					} catch (error) {
						// Keep the stored id so n8n can retry the unsubscribe later.
						this.logger.warn('Kataven: could not delete the webhook subscription', {
							error: (error as Error).message,
						});
						return false;
					}
				}
				clearStoredHook(webhookData);
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const req = this.getRequestObject();
		const options = this.getNodeParameter('options', {}) as IDataObject;
		const webhookData = this.getWorkflowStaticData('node');
		const secret = typeof webhookData.signingSecret === 'string' ? webhookData.signingSecret : '';

		if (options.verifySignature !== false && secret !== '') {
			const result = verifySignature({
				secret,
				header: req.headers['x-kataven-signature'],
				rawBody: req.rawBody,
			});
			if (!result.valid) {
				// 401, never 410: a 410 tells Kataven to delete the subscription.
				const res = this.getResponseObject();
				res.status(401).json({ error: 'invalid_signature', reason: result.reason });
				return { noWebhookResponse: true };
			}
		}

		const body = this.getBodyData();
		const event = this.getNodeParameter('event') as string;
		if (typeof body.event === 'string' && body.event !== event) {
			// Not the event this trigger listens to; acknowledge and ignore.
			return {};
		}

		return {
			workflowData: [this.helpers.returnJsonArray(body)],
		};
	}
}
