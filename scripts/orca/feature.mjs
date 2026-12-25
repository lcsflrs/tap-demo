import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

const launcher = fileURLToPath(import.meta.url);
const root = fileURLToPath(new URL('../../', import.meta.url));
const bundled = resolve(process.env.LOCALAPPDATA ?? '', 'Programs/orca/resources/bin/orca.exe');
const cli = process.platform === 'win32' && existsSync(bundled) ? bundled : 'orca';
const astra = ['codex', 'gpt-6.3-astra'];
const roles = {
  implementer: [['claude', 'claude-sonnet-5-6']],
  reviewer: [['claude', 'claude-opus-5-6']],
  council: [astra, ['claude', 'claude-fable-5-2']],
};

function orca(args, input) {
  return new Promise((accept, reject) => {
    const child = spawn(cli, [...args, '--environment', 'local', '--json'], {
      windowsHide: true,
      shell: false,
    });
    let output = '';
    let errors = '';
    child.stdout.setEncoding('utf8').on('data', (s) => { output += s; });
    child.stderr.setEncoding('utf8').on('data', (s) => { errors += s; });
    child.on('error', reject);
    child.stdin.on('error', (e) => { if (e.code !== 'EPIPE') reject(e); });
    child.stdin.end(input);
    child.on('close', (code) => {
      let receipt;
      try {
        receipt = JSON.parse(output);
      } catch {
        reject(new Error(errors || output || 'O Orca não retornou um recibo. Confira a sessão antes de repetir.'));
        return;
      }
      if (code !== 0 || !receipt.ok) reject(new Error(output || errors));
      else accept(receipt.result);
    });
  });
}

async function check() {
  const [workspace, installed, codex, claude] = await Promise.all([
    orca(['worktree', 'current']), orca(['agent', 'installed']),
    orca(['agent', 'models', '--agent', 'codex']), orca(['agent', 'models', '--agent', 'claude']),
    orca(['orchestration', 'run-list']),
  ]);
  const wt = workspace.worktree;
  if (resolve(wt.path) !== resolve(root)) throw new Error('Inicie o fluxo na raiz do tap.');
  for (const [agent, model] of Object.values(roles).flat()) {
    const provider = agent === 'codex' ? codex : claude;
    if (!installed.agents.some(a => a.id === agent) || !provider.models.some(m => m.id === model)) {
      throw new Error(`O Orca não encontrou ${agent} com ${model}. Nenhum substituto foi selecionado.`);
    }
  }
  for (const role of Object.keys(roles)) instructions(role);
  instructions('planner');
  return wt;
}

function instructions(role) {
  const dir = ['implementer', 'reviewer'].includes(role) ? '.claude/agents' : 'scripts/orca';
  return readFileSync(resolve(root, dir, role + '.md'), 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim();
}

export function featureName(title) {
  const clean = title.trim().replace(/^(?:feature|feat|funcionalidade)\s*:\s*/i, '');
  const slug = clean.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!slug || /[\\/]/.test(clean) || clean.includes('..')) {
    throw new Error('Nada enviado. Digite um título com letras ou números, sem caminhos de arquivo.');
  }
  return slug;
}

export async function launch(title, request, run = orca) {
  const name = featureName(title);
  if (!request?.trim()) throw new Error('Nada enviado. Descreva o que deseja fazer.');
  const prompt = instructions('planner').replaceAll('{{launcher}}', launcher.replaceAll('\\', '/'))
    + '\n\n## Pedido do usuário\n\n' + title.trim() + '\n\n' + request.trim();
  console.log(`Enviando ao Orca para criar codex/${name}…`);
  const result = await run(['worktree', 'create', '--name', name, '--branch', 'codex/' + name,
    '--base-branch', 'origin/develop', '--no-parent', '--setup', 'run', '--agent', astra[0], '--model', astra[1], '--prompt', prompt]);
  const delivery = result.launch?.prompt?.outcome;
  if (!['journaled', 'handed-to-terminal'].includes(delivery)) {
    throw new Error('Entrega ao Planner não confirmada. Inspecione a worktree antes de repetir.\n' + JSON.stringify(result));
  }
  console.log(`Pedido enviado ao Planner. Abra ${result.worktree?.displayName ?? name} na barra lateral do Orca.`);
  console.log(`Branch ${result.worktree?.branch?.replace(/^refs\/heads\//, '') ?? 'codex/' + name}`);
  return result;
}

export async function dispatch(role, brief, run = orca) {
  if (!Object.hasOwn(roles, role) || !brief?.trim()) throw new Error('Informe o papel e um brief.');
  const { worktree } = await run(['worktree', 'current']);
  if (worktree.isMainWorktree || resolve(worktree.path) !== process.cwd()) {
    throw new Error('Despache a partir da raiz da worktree da feature.');
  }
  const { runId } = await run(['orchestration', 'run-current']);
  if (!runId) throw new Error('O Planner precisa iniciar uma Run do Orca nesta sessão.');
  const profile = instructions(role);
  const spec = [profile, 'Neste dispatch, o Planner coordena e você executa somente o papel recebido, mesmo se a base trouxer a skill dev-workflow ou se uma skill do Superpowers pedir outro fluxo.',
    'Siga o protocolo do Orca para perguntas e conclusão, inclusive em modo de leitura.',
    'Não crie subagentes nem faça commit, push, PR ou merge.', '## Brief do Planner', brief,
    'Placement: this machine (local), conforme solicitado pelo usuário.'].join('\n\n');
  return Promise.allSettled(roles[role].map(([agent, model]) => run([
    'orchestration', 'worker-start', '--run', runId, '--worktree', 'current', '--agent', agent, '--model', model,
    '--task-title', `${role} · ${model}`, '--spec-file', '-',
  ], spec)));
}

async function main([command, ...args]) {
  if (command === '--dispatch') {
    const [role, file] = args;
    if (!file || resolve(file) !== resolve('out/orca', role + '.md')) {
      throw new Error('Use o arquivo out/orca/<papel>.md da própria feature.');
    }
    const receipts = await dispatch(role, readFileSync(file, 'utf8'));
    for (const receipt of receipts) {
      if (receipt.status === 'fulfilled') console.log(JSON.stringify(receipt.value));
      else {
        console.error(receipt.reason.message);
        process.exitCode = 1;
      }
    }
    return;
  }
  const wt = await check();
  console.log('tap · Orca local · ' + wt.displayName);
  console.log(`Planner ${astra[1]}  →  Implementer ${roles.implementer[0][1]}  →  Reviewer ${roles.reviewer[0][1]}`);
  console.log('Council em caso de conflito · ' + roles.council.map(([, model]) => model).join(' + '));
  if (command === '--check') return;
  if (command) return launch(command, args.join(' '));
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    while (true) {
      const title = (await rl.question('\nTítulo da feature (ex. Retry no consumo de eventos, Enter para sair) > ')).trim();
      if (!title) break;
      try {
        console.log('Nome no Orca · ' + featureName(title));
        const request = await rl.question('O que deseja fazer? > ');
        await launch(title, request);
      } catch (error) { console.error(error.message); }
    }
  } finally {
    rl.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === launcher) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
