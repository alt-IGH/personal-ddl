import { handleRequest } from '../../server/api.js';
export const onRequest = context => handleRequest(context.request, context.env, context);
