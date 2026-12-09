import {
	NodeApiError,
	NodeConnectionTypes,
	NodeOperationError,
	type IDataObject,
	type IExecuteFunctions,
	type INodeExecutionData,
	type INodeType,
	type INodeTypeDescription,
	type JsonObject,
} from 'n8n-workflow';

import { buildOriginateBody, getAgents, getPhoneNumbers, katavenApiRequest } from '../shared/GenericFunctions';

export class Kataven implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Kataven',
		name: 'kataven',
		icon: { light: 'file:../../icons/kataven.svg', dark: 'file:../../icons/kataven.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Start outbound calls, look up calls and list agents in Kataven',
		defaults: {
			name: 'Kataven',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'katavenApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Agent', value: 'agent' },
					{ name: 'Call', value: 'call' },
				],
				default: 'call',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['call'] } },
				options: [
					{
						name: 'Get',
						value: 'get',
						description: 'Get a call and its analysis',
						action: 'Get a call',
					},
					{
						name: 'Start Outbound Call',
						value: 'startOutbound',
						description: 'Have an agent call a phone number',
						action: 'Start an outbound call',
					},
				],
				default: 'startOutbound',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['agent'] } },
				options: [
					{
						name: 'Get Many',
						value: 'getAll',
						description: 'List your agents',
						action: 'Get many agents',
					},
				],
				default: 'getAll',
			},
			{
				displayName: 'Agent Name or ID',
				name: 'agentId',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getAgents' },
				required: true,
				default: '',
				displayOptions: { show: { resource: ['call'], operation: ['startOutbound'] } },
				description:
					'The agent that makes the call. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
			{
				displayName: 'From Number Name or ID',
				name: 'fromNumber',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getPhoneNumbers' },
				required: true,
				default: '',
				displayOptions: { show: { resource: ['call'], operation: ['startOutbound'] } },
				description:
					'One of your Kataven phone numbers. Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
			{
				displayName: 'To Number',
				name: 'toNumber',
				type: 'string',
				required: true,
				default: '',
				placeholder: 'e.g. +14155550199',
				displayOptions: { show: { resource: ['call'], operation: ['startOutbound'] } },
				description: 'The number to call, in international format',
			},
			{
				displayName: 'Return All',
				name: 'returnAll',
				type: 'boolean',
				default: false,
				displayOptions: { show: { resource: ['agent'], operation: ['getAll'] } },
				description: 'Whether to return all results or only up to a given limit',
			},
			{
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				typeOptions: { minValue: 1 },
				default: 50,
				displayOptions: { show: { resource: ['agent'], operation: ['getAll'], returnAll: [false] } },
				description: 'Max number of results to return',
			},
			{
				displayName: 'Call ID',
				name: 'callId',
				type: 'string',
				required: true,
				default: '',
				displayOptions: { show: { resource: ['call'], operation: ['get'] } },
				description: "The call ID, from a Kataven Trigger (under 'data.call') or from Start Outbound Call ('session_id')",
			},
		],
	};

	methods = {
		loadOptions: {
			getAgents,
			getPhoneNumbers,
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;
				let output: IDataObject | IDataObject[];

				if (resource === 'call' && operation === 'startOutbound') {
					const body = buildOriginateBody({
						fromNumber: this.getNodeParameter('fromNumber', i) as string,
						toNumber: this.getNodeParameter('toNumber', i) as string,
						agentId: this.getNodeParameter('agentId', i) as string,
					});
					output = (await katavenApiRequest.call(this, 'POST', '/calls/originate', body)) as IDataObject;
				} else if (resource === 'call' && operation === 'get') {
					const callId = String(this.getNodeParameter('callId', i)).trim();
					if (callId === '') {
						throw new NodeOperationError(this.getNode(), 'Call ID is required', { itemIndex: i });
					}
					output = (await katavenApiRequest.call(
						this,
						'GET',
						`/automations/calls/${encodeURIComponent(callId)}`,
					)) as IDataObject;
				} else if (resource === 'agent' && operation === 'getAll') {
					// The API returns every agent (up to 500) in one page; Limit trims it here.
					const response = (await katavenApiRequest.call(this, 'GET', '/automations/agents')) as IDataObject;
					const agents = (response.items as IDataObject[] | undefined) ?? [];
					const returnAll = this.getNodeParameter('returnAll', i, false) as boolean;
					output = returnAll ? agents : agents.slice(0, this.getNodeParameter('limit', i, 50) as number);
				} else {
					throw new NodeOperationError(this.getNode(), `Unsupported operation: ${resource}.${operation}`, {
						itemIndex: i,
					});
				}

				returnData.push(
					...this.helpers.constructExecutionMetaData(this.helpers.returnJsonArray(output), {
						itemData: { item: i },
					}),
				);
			} catch (error) {
				if (this.continueOnFail()) {
					returnData.push({ json: { error: (error as Error).message }, pairedItem: { item: i } });
					continue;
				}
				if (error instanceof NodeOperationError) {
					throw new NodeOperationError(this.getNode(), error, { itemIndex: i });
				}
				// NodeApiError hands back an error the request helper already wrapped.
				throw new NodeApiError(this.getNode(), error as JsonObject, { itemIndex: i });
			}
		}

		return [returnData];
	}
}
