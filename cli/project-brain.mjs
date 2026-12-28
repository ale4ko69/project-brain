#!/usr/bin/env node
import { createProjectBrainClient, ProjectBrainError } from '../sdk/client.mjs';
import { createProjectBrainGroupClient } from '../sdk/group-client.mjs';

const HELP = `Project Brain read-only knowledge CLI
Usage:
  node cli/project-brain.mjs capabilities [options]
  node cli/project-brain.mjs search --source SLUG --query TEXT [--limit 1-8] [options]
  node cli/project-brain.mjs page --source SLUG --path INDEXED_PATH --revision REV [options]
  node cli/project-brain.mjs group-capabilities [options]
  node cli/project-brain.mjs group-search --group-id UUID --version N --scope-digest SHA256 --query TEXT [options]
  node cli/project-brain.mjs group-page --group-id UUID --version N --scope-digest SHA256 --source-id UUID --revision REV --path INDEXED_PATH [options]
Options:
  --endpoint URL           Exact knowledge API endpoint (or PROJECT_BRAIN_ENDPOINT)
  --token-stdin            Read opaque bearer credential from non-interactive stdin
  --timeout-ms N           Total timeout 100-60000 ms (default 15000)
  --allow-insecure-loopback Explicit HTTP test-only opt-in (127.0.0.1 or [::1])
Credential: PROJECT_BRAIN_TOKEN or --token-stdin, never a command-line argument.
Output: JSON on stdout; fixed JSON error on stderr. No default endpoint or credential.
Group commands require the exact local /api/knowledge/v1/group endpoint and a dedicated group bearer credential.
The API must be activated and authorized by your Project Brain host. No live setup is implied.
`;
const CONTROL = /[\x00-\x1f\x7f]/u;
const SOURCE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const SHA = /^[a-f0-9]{64}$/;
const REVISION = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const AUTH = /^[A-Za-z0-9._~+/\-]+=*$/;
const MAX_TOKEN = 4089;
class CliError extends Error { constructor(code, status, exit) { super(code); this.code = code; this.status = status; this.exit = exit; } }
function invalid() { return new CliError('invalid_arguments', 0, 2); }
function parse(args) {
  const [operation, ...rest] = args;
  if (!['capabilities', 'search', 'page','group-capabilities','group-search','group-page'].includes(operation)) throw invalid();
  const group=operation.startsWith('group-'),action=group?operation.slice(6):operation;
  const common = ['--endpoint','--token-stdin','--timeout-ms','--allow-insecure-loopback'];
  const specific = group?(action==='search'?['--group-id','--version','--scope-digest','--query']:action==='page'?['--group-id','--version','--scope-digest','--source-id','--path','--revision']:[]):operation === 'search' ? ['--source','--query','--limit'] : operation === 'page' ? ['--source','--path','--revision'] : [];
  const flags = Object.create(null);
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i]; if (![...common,...specific].includes(flag) || Object.hasOwn(flags,flag)) throw invalid();
    if (['--token-stdin','--allow-insecure-loopback'].includes(flag)) flags[flag] = true;
    else { const value = rest[++i]; if (typeof value !== 'string' || !value.length || value.startsWith('--') || CONTROL.test(value)) throw invalid(); flags[flag] = value; }
  }
  function integer(input, min, max) { if (!/^\d+$/.test(input ?? '') || !Number.isSafeInteger(Number(input)) || Number(input) < min || Number(input) > max) throw invalid(); return Number(input); }
  const input = {};
  if(group&&action!=='capabilities'){if(!UUID.test(flags['--group-id']??'')||!SHA.test(flags['--scope-digest']??''))throw invalid();Object.assign(input,{groupId:flags['--group-id'],version:integer(flags['--version'],1,Number.MAX_SAFE_INTEGER),scopeDigest:flags['--scope-digest']});}
  if (operation === 'search' || operation === 'page') { if (!SOURCE.test(flags['--source'] ?? '')) throw invalid(); input.source = flags['--source']; }
  if (action === 'search') {
    const query = flags['--query']?.trim(); if (!query || query.length < 2 || query.length > 1000 || Buffer.byteLength(query) > 4000) throw invalid(); input[group?'question':'query'] = query;
    if (flags['--limit'] !== undefined) input.limit = integer(flags['--limit'],1,8);
  }
  if (action === 'page') { if (!flags['--path'] || flags['--path'].length > 512 || !REVISION.test(flags['--revision'] ?? '')) throw invalid(); input.path = flags['--path']; input[group?'ref':'revision'] = flags['--revision'];if(group){if(!UUID.test(flags['--source-id']??''))throw invalid();input.sourceId=flags['--source-id'];} }
  return { operation,group,action,input, endpoint: flags['--endpoint'] ?? process.env.PROJECT_BRAIN_ENDPOINT,
    tokenStdin: flags['--token-stdin'] === true, insecure: flags['--allow-insecure-loopback'] === true,
    timeoutMs: flags['--timeout-ms'] === undefined ? 15000 : integer(flags['--timeout-ms'],100,60000) };
}
function readToken(signal) {
  return new Promise((resolve,reject) => {
    if (process.stdin.isTTY || signal.aborted) return reject(new CliError('credential_required',0,2));
    let size = 0; const chunks = [];
    const cleanup = () => { process.stdin.off('data', onData); process.stdin.off('end', onEnd); process.stdin.off('error', fail); signal.removeEventListener('abort', fail); process.stdin.pause(); };
    const fail = () => { cleanup(); process.stdin.destroy(); reject(new CliError('credential_required',0,2)); };
    const onData = data => { size += data.length; if (size > MAX_TOKEN + 2) return fail(); chunks.push(data); };
    const onEnd = () => { cleanup(); try { resolve(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)).replace(/\r?\n$/,'')); } catch { reject(new CliError('credential_required',0,2)); } };
    process.stdin.on('data',onData); process.stdin.once('end',onEnd); process.stdin.once('error',fail); signal.addEventListener('abort',fail,{once:true});
    process.stdin.resume();
  });
}
let timer, controller, stopReason, token;
function stop(reason) { stopReason ??= reason; controller?.abort(); }
const interrupt = () => stop('cancelled');
try {
  const args = process.argv.slice(2);
  if (!args.length || (args.length === 1 && ['--help','-h','help'].includes(args[0]))) process.stdout.write(HELP);
  else {
    const options = parse(args);
    if (!options.endpoint) throw invalid();
    controller = new AbortController();
    const signal = controller.signal;
    timer = setTimeout(() => stop('timeout'), options.timeoutMs);
    process.once('SIGINT',interrupt);
    // Validate the endpoint before reading credentials or sending a request.
    let client;
    try { client = (options.group?createProjectBrainGroupClient:createProjectBrainClient)({endpoint:options.endpoint,allowInsecureLoopback:options.insecure,getCredential:async()=>token}); }
    catch { throw new CliError('invalid_endpoint',0,2); }
    if (options.tokenStdin && process.env.PROJECT_BRAIN_TOKEN !== undefined) throw new CliError('ambiguous_credential',0,2);
    token = options.tokenStdin ? await readToken(signal) : process.env.PROJECT_BRAIN_TOKEN;
    if (typeof token !== 'string' || token.length > MAX_TOKEN || !AUTH.test(token)) throw new CliError('credential_required',0,2);
    const caps=options.group?await client.capabilities({signal}):null;
    const result = options.action === 'capabilities' ? (caps??await client.capabilities({signal})) : await client[options.action](options.input,{signal});
    if (signal.aborted) throw new CliError('cancelled',0,130);
    const output = JSON.stringify(result);
    // A compromised/misconfigured host must not echo the supplied credential into CLI output.
    if (output.includes(token)) throw new CliError('unavailable',0,1);
    process.stdout.write(output + '\n');
  }
} catch (e) {
  const error = stopReason === 'timeout' ? new CliError('timeout',0,124) : stopReason === 'cancelled' ? new CliError('cancelled',0,130) : e instanceof CliError ? e : e instanceof ProjectBrainError ? new CliError(e.code,e.status,1) : new CliError('unavailable',0,1);
  process.stderr.write(JSON.stringify({error:{code:error.code,status:error.status}}) + '\n');
  process.exitCode = error.exit;
} finally {
  token = undefined; clearTimeout(timer); process.removeListener('SIGINT',interrupt);
}
