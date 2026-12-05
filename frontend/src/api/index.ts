import { createHttpApi } from './httpApi';
import { mockApi } from './mockApi';
import type { Api } from './types';

const baseUrl = import.meta.env.VITE_API_BASE_URL?.trim();

/** Mock mode is on when asked for, or when no API URL is configured. */
export const USING_MOCK_API = import.meta.env.VITE_USE_MOCK_API === 'true' || !baseUrl;

export const api: Api = USING_MOCK_API ? mockApi : createHttpApi(baseUrl!);

export { ApiError } from './types';
export type * from './types';
