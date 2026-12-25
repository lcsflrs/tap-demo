import assert from 'node:assert/strict';
import test from 'node:test';
import { dispatch, featureName, launch } from './feature.mjs';

function option(args, flag) {
  assert.ok(args.includes(flag), flag);
  return args[args.indexOf(flag) + 1];
}

test('each request opens an independent worktree with Astra and the original request', async () => {
  const launches = [];
  const run = async args => {
    launches.push(args);
    return { launch: { prompt: { outcome: 'journaled' } } };
  };
  const request = 'Rever o campo "reserva" & o retry por serviço';
  await launch('reservas', request, run);
  await launch('pedidos', 'Consultar pedidos', run);
  assert.deepEqual(launches.map(args => option(args, '--branch')), ['codex/reservas', 'codex/pedidos']);
  for (const args of launches) {
    assert.deepEqual(args.slice(0, 2), ['worktree', 'create']);
    assert.ok(args.includes('--no-parent'));
    assert.equal(option(args, '--base-branch'), 'origin/develop');
    assert.equal(option(args, '--agent'), 'codex');
    assert.equal(option(args, '--model'), 'gpt-6.3-astra');
  }
  assert.ok(option(launches[0], '--prompt').endsWith(request));
  await assert.rejects(launch('../reservas', request, run));
  await assert.rejects(launch('vazia', '  ', run));
  assert.equal(launches.length, 2);
});

test('a human title becomes a safe branch name while the Planner gets the full request', async () => {
  const title = 'Feature: Backend structure';
  const description = 'Quero usar o banco postgresql, quero tudo containerizado';
  const launches = [];
  await launch(title, description, async args => {
    launches.push(args);
    return { launch: { prompt: { outcome: 'handed-to-terminal' } } };
  });
  assert.equal(launches.length, 1);
  assert.equal(option(launches[0], '--name'), 'backend-structure');
  assert.equal(option(launches[0], '--branch'), 'codex/backend-structure');
  assert.ok(option(launches[0], '--prompt').endsWith(title + '\n\n' + description));
  assert.equal(featureName('   Histórico de  SAÍDAS!  '), 'historico-de-saidas');
  assert.equal(featureName('Funcionalidade: Carga & expedição'), 'carga-expedicao');
  assert.throws(() => featureName('Feature:   '));
  assert.throws(() => featureName('..\\teste'));
});

test('an uncertain launch is reported without retrying', async () => {
  let attempts = 0;
  await assert.rejects(launch('estoque', 'Listar', async () => { attempts++; return {}; }));
  assert.equal(attempts, 1);
});

function fixture({ main = false, runId = 'run_feature', fail = '' } = {}) {
  const workers = [];
  const run = async (args, spec) => {
    if (args[1] === 'current') return { worktree: { path: process.cwd(), isMainWorktree: main } };
    if (args[1] === 'run-current') return { runId };
    assert.deepEqual(args.slice(0, 2), ['orchestration', 'worker-start']);
    assert.equal(option(args, '--worktree'), 'current');
    assert.equal(option(args, '--run'), runId);
    assert.equal(option(args, '--spec-file'), '-');
    const model = option(args, '--model');
    workers.push([option(args, '--agent'), model, spec]);
    if (model === fail) throw new Error('provider offline');
    return { model };
  };
  return { run, workers };
}

test('implementation and review each start exactly one worker in the same Run', async () => {
  const { run, workers } = fixture();
  for (const role of ['implementer', 'reviewer']) {
    const [receipt] = await dispatch(role, 'Examinar pedido 123', run);
    assert.equal(receipt.status, 'fulfilled');
  }
  assert.deepEqual(workers.map(w => w.slice(0, 2)), [
    ['claude', 'claude-sonnet-5-6'], ['claude', 'claude-opus-5-6'],
  ]);
  assert.notEqual(workers[0][2], workers[1][2]);
  assert.ok(workers.every(w => w[2].includes('Examinar pedido 123')));
});

test('Council gives both agents the same case and preserves partial failure', async () => {
  const { run, workers } = fixture({ fail: 'claude-fable-5-2' });
  const receipts = await dispatch('council', 'Divergência sobre concorrência', run);
  assert.deepEqual(workers.map(w => w.slice(0, 2)), [
    ['codex', 'gpt-6.3-astra'], ['claude', 'claude-fable-5-2'],
  ]);
  assert.equal(workers[0][2], workers[1][2]);
  assert.deepEqual(receipts.map(r => r.status), ['fulfilled', 'rejected']);
});

test('no dispatch from main, without an active Run or without a brief', async () => {
  for (const options of [{ main: true }, { runId: null }]) {
    const { run, workers } = fixture(options);
    await assert.rejects(dispatch('implementer', 'Tarefa', run));
    await assert.rejects(dispatch('reviewer', ' ', run));
    assert.deepEqual(workers, []);
  }
});
