import type { RequestHandler } from "./$types";
import { healthResponse } from "$lib/server/processing/process-request.js";

export const prerender = false;

export const GET: RequestHandler = () => healthResponse();
