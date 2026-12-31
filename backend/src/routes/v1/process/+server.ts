import type { RequestHandler } from "./$types";
import { handleProcessRequest } from "$lib/server/processing/process-request.js";

export const prerender = false;

export const POST: RequestHandler = ({ request }) => handleProcessRequest(request);
