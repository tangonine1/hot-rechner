// Pages Functions (functions/): same password protection as the Worker, for hot.emb500.de on Cloudflare Pages.
import { practiceGate, markPrivate, handleLogin } from "./practice-auth.js";
export const gate = async ({ request, env, next }) => (await practiceGate(request, env)) || markPrivate(await next());
export const login = ({ request, env }) => handleLogin(request, env);
