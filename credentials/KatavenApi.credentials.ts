import type {
	IAuthenticateGeneric,
	Icon,
	ICredentialTestRequest,
	ICredentialType,
	INodeProperties,
} from 'n8n-workflow';

export class KatavenApi implements ICredentialType {
	name = 'katavenApi';

	displayName = 'Kataven API';

	icon: Icon = { light: 'file:../icons/kataven.svg', dark: 'file:../icons/kataven.dark.svg' };

	documentationUrl = 'https://docs.kataven.ai/guides/integrations-and-automations';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description:
				'Create an API key in Kataven under Settings → API keys (choose the Automations access). It starts with sk_live_.',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://api.kataven.ai/v1',
			description: 'Leave as is unless Kataven support gives you a different address',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: '={{$credentials.baseUrl}}',
			url: '/automations/me',
			method: 'GET',
		},
	};
}
