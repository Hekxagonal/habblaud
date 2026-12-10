// Fork (Board): a allowlist só de leitura das CLIs (o que passa e o que é recusado) e o executor por cima dela.
import { describe, expect, it } from 'vitest';
import type { PluginCliRule } from '../../shared/board-plugin';
import { assertReadOnly, assertWriteAllowed, CliError, createBoardCli, firstErrorLine, type Cli, type Exec, type ExecResult } from './cli';

const HOST = 'gitlab.example.com';
const ORG = 'https://dev.azure.com/acme';
const scope = { gitlabHosts: [HOST], githubRepos: ['acme/loja-web'] };

const allowed = (cli: Cli, args: string[], rules?: PluginCliRule[]) => expect(() => assertReadOnly(cli, args, { ...scope, rules })).not.toThrow();
const blocked = (cli: Cli, args: string[], rules?: PluginCliRule[]) => expect(() => assertReadOnly(cli, args, { ...scope, rules })).toThrow(CliError);

describe('allowlist do az', () => {
  it('deixa passar as leituras conhecidas', () => {
    allowed('az', ['boards', 'query', '--org', ORG, '--wiql', 'SELECT [System.Id] FROM WorkItems']);
    allowed('az', ['boards', 'work-item', 'show', '--id', '12', '--expand', 'relations', '--org', ORG]);
    allowed('az', ['repos', 'list', '--org', ORG, '--project', 'Loja']);
    allowed('az', ['repos', 'pr', 'list', '--org', ORG]);
    allowed('az', ['repos', 'pr', 'show', '--id', '7']);
    allowed('az', ['repos', 'pr', 'work-item', 'list', '--id', '7']);
  });

  it('recusa o que escreve e o que não está na lista', () => {
    blocked('az', ['boards', 'work-item', 'update', '--id', '12', '--state', 'Closed']);
    blocked('az', ['boards', 'work-item', 'create', '--title', 'x', '--type', 'Task']);
    blocked('az', ['boards', 'work-item', 'delete', '--id', '12']);
    blocked('az', ['repos', 'pr', 'create', '--title', 'x']);
    blocked('az', ['repos', 'pr', 'update', '--id', '7', '--status', 'completed']);
    blocked('az', ['repos', 'pr', 'work-item', 'add', '--id', '7', '--work-items', '12']);
    blocked('az', ['repos', 'create', '--name', 'x']);
    blocked('az', ['pipelines', 'runs', 'list']);
    blocked('az', ['login']);
    blocked('az', []);
  });

  it('recusa argumento com @arquivo', () => {
    blocked('az', ['boards', 'query', '--wiql', '@consulta.txt']);
  });

  it('devops invoke: só GET, sem corpo e só dos recursos da lista', () => {
    const invoke = (...more: string[]) => ['devops', 'invoke', '--org', ORG, ...more];
    allowed('az', invoke('--area', 'wit', '--resource', 'comments', '--http-method', 'GET', '--route-parameters', 'workItemId=12'));
    allowed('az', invoke('--area', 'git', '--resource', 'pullRequestThreads', '--http-method', 'get'));
    allowed('az', invoke('--area=wit', '--resource=comments', '--http-method=GET'));

    blocked('az', invoke('--area', 'wit', '--resource', 'comments', '--http-method', 'POST'));
    blocked('az', invoke('--area', 'wit', '--resource', 'comments', '--http-method', 'PATCH'));
    // Sem --http-method o az até usa GET, mas aqui tem que vir escrito.
    blocked('az', invoke('--area', 'wit', '--resource', 'comments'));
    blocked('az', invoke('--area', 'wit', '--resource', 'workItems', '--http-method', 'GET'));
    blocked('az', invoke('--area', 'build', '--resource', 'timeline', '--http-method', 'GET'));
    blocked('az', invoke('--area', 'wit', '--resource', 'comments', '--http-method', 'GET', '--in-file', 'corpo.json'));
    blocked('az', invoke('--area', 'wit', '--resource', 'comments', '--http-method', 'GET', '--in-file=corpo.json'));
  });
});

describe('allowlist do glab', () => {
  it('deixa passar o GET de um host configurado', () => {
    allowed('glab', ['api', '--hostname', HOST, 'issues?scope=all&state=opened&per_page=100&page=1']);
    allowed('glab', ['api', 'projects/12/merge_requests/3/notes', '--hostname', HOST]);
    allowed('glab', ['api', `--hostname=${HOST}`, 'issues']);
    allowed('glab', ['api', '--hostname', 'GitLab.Example.com', 'issues']);
  });

  it('recusa as flags que mudam o método ou mandam corpo', () => {
    blocked('glab', ['api', '--hostname', HOST, 'issues', '-X', 'POST']);
    blocked('glab', ['api', '--hostname', HOST, 'issues', '--method', 'DELETE']);
    blocked('glab', ['api', '--hostname', HOST, 'issues', '--method=PUT']);
    blocked('glab', ['api', '--hostname', HOST, 'projects/12/issues', '-f', 'title=x']);
    blocked('glab', ['api', '--hostname', HOST, 'projects/12/issues', '-F', 'title=x']);
    blocked('glab', ['api', '--hostname', HOST, 'projects/12/issues', '--field', 'title=x']);
    blocked('glab', ['api', '--hostname', HOST, 'projects/12/issues', '--raw-field', 'title=x']);
    blocked('glab', ['api', '--hostname', HOST, 'projects/12/issues', '--input', 'corpo.json']);
  });

  it('recusa host fora da configuração, graphql e o que não é `glab api`', () => {
    blocked('glab', ['api', '--hostname', 'gitlab.outro.example', 'issues']);
    blocked('glab', ['api', 'issues']);
    blocked('glab', ['api', '--hostname', HOST, 'graphql']);
    blocked('glab', ['api', '--hostname', HOST, 'graphql?query=x']);
    blocked('glab', ['api', '--hostname', HOST, 'https://gitlab.outro.example/api/v4/issues']);
    blocked('glab', ['api', '--hostname', HOST]);
    blocked('glab', ['issue', 'list']);
    blocked('glab', ['mr', 'merge', '3']);
  });
});

describe('allowlist do gh', () => {
  it('deixa passar a leitura dos PRs, dos comentários e dos commits de um repositório configurado', () => {
    allowed('gh', ['api', 'repos/acme/loja-web/pulls?state=all&sort=updated&direction=desc&per_page=100&page=1']);
    allowed('gh', ['api', 'repos/acme/loja-web/pulls/12']);
    allowed('gh', ['api', 'repos/acme/loja-web/pulls/12/reviews?per_page=100']);
    allowed('gh', ['api', 'repos/acme/loja-web/issues/12/comments']);
    allowed('gh', ['api', 'repos/acme/loja-web/commits/abc123/check-runs']);
    allowed('gh', ['api', 'repos/Acme/Loja-Web/pulls']);
  });

  it('recusa qualquer flag: sem elas o `gh api` só faz GET no github.com', () => {
    for (const flags of [['-X', 'POST'], ['--method', 'DELETE'], ['--method=PUT'], ['-f', 'title=x'], ['-F', 'title=x'], ['--field', 'body=x'], ['--raw-field', 'body=x'], ['--input', 'corpo.json'], ['--hostname', 'github.outro.example'], ['--paginate'], ['-H', 'X-HTTP-Method-Override: DELETE']]) {
      blocked('gh', ['api', 'repos/acme/loja-web/pulls/12', ...flags]);
      blocked('gh', ['api', ...flags, 'repos/acme/loja-web/pulls/12']);
    }
  });

  it('recusa repositório fora da configuração, outros recursos, graphql e o que não é `gh api`', () => {
    blocked('gh', ['api', 'repos/acme/outro/pulls']);
    blocked('gh', ['api', 'repos/outra/loja-web/pulls']);
    blocked('gh', ['api', 'repos/acme/loja-web']);
    blocked('gh', ['api', 'repos/acme/loja-web/contents/.env']);
    blocked('gh', ['api', 'repos/acme/loja-web/pulls/../../outro/pulls']);
    blocked('gh', ['api', 'user']);
    blocked('gh', ['api', 'graphql']);
    blocked('gh', ['api', 'https://api.github.com/repos/acme/loja-web/pulls']);
    blocked('gh', ['api']);
    blocked('gh', ['pr', 'merge', '12']);
    blocked('gh', ['pr', 'list']);
    expect(() => assertReadOnly('gh', ['api', 'repos/acme/loja-web/pulls'], { gitlabHosts: [] })).toThrow(CliError);
  });
});

describe('a escrita do gh (assertWriteAllowed)', () => {
  const repos = ['acme/loja-web'];
  const ok = (method: string, endpoint: string) => expect(() => assertWriteAllowed(method, endpoint, repos)).not.toThrow();
  const no = (method: string, endpoint: string, list = repos) => expect(() => assertWriteAllowed(method, endpoint, list)).toThrow(CliError);

  it('deixa passar só as operações de PR conhecidas, com o método de cada uma', () => {
    ok('POST', 'repos/acme/loja-web/issues/12/comments');
    ok('POST', 'repos/acme/loja-web/pulls/12/comments/77/replies');
    ok('PATCH', 'repos/acme/loja-web/pulls/12');
    ok('POST', 'repos/acme/loja-web/pulls/12/requested_reviewers');
    ok('DELETE', 'repos/acme/loja-web/pulls/12/requested_reviewers');
    ok('POST', 'repos/acme/loja-web/pulls/12/reviews');
    ok('PUT', 'repos/Acme/Loja-Web/pulls/12/merge');
  });

  it('recusa repositório fora da lista de escrita, mesmo configurado para leitura, e a lista vazia', () => {
    no('POST', 'repos/acme/loja-api/issues/12/comments');
    no('PUT', 'repos/outra/loja-web/pulls/12/merge');
    no('POST', 'repos/acme/loja-web/issues/12/comments', []);
  });

  it('recusa o que não é operação de PR ou vem com outro método', () => {
    no('DELETE', 'repos/acme/loja-web/pulls/12');
    no('DELETE', 'repos/acme/loja-web/issues/comments/5');
    no('PATCH', 'repos/acme/loja-web/issues/comments/5');
    no('DELETE', 'repos/acme/loja-web/git/refs/heads/main');
    no('PUT', 'repos/acme/loja-web/contents/README.md');
    no('POST', 'repos/acme/loja-web/pulls');
    no('PATCH', 'repos/acme/loja-web');
    no('DELETE', 'repos/acme/loja-web');
    no('POST', 'repos/acme/loja-web/pulls/12/merge');
    no('PUT', 'repos/acme/loja-web/pulls/12/merge?x=1');
    no('POST', 'repos/acme/loja-web/pulls/12/../../../loja-api/issues/1/comments');
    no('POST', 'graphql');
    no('POST', 'https://api.github.com/repos/acme/loja-web/issues/12/comments');
    no('GET', 'repos/acme/loja-web/pulls/12');
  });
});

describe('allowlist do git', () => {
  it('só `git remote get-url`', () => {
    allowed('git', ['-C', '/repos/loja-web', 'remote', 'get-url', 'origin']);
    allowed('git', ['remote', 'get-url', 'origin']);

    blocked('git', ['-C', '/repos/loja-web', 'remote', 'set-url', 'origin', 'x']);
    blocked('git', ['-C', '/repos/loja-web', 'remote', 'get-url', 'origin', '--push']);
    blocked('git', ['-C', '/repos/loja-web', 'remote', 'get-url']);
    blocked('git', ['-C', '/repos/loja-web', 'push']);
    blocked('git', ['status']);
    blocked('git', ['-c', 'core.sshCommand=x', 'remote', 'get-url', 'origin']);
  });
});

describe('regras dos plugins', () => {
  it('um prefixo a mais do az só vale com a regra', () => {
    const args = ['pipelines', 'runs', 'list', '--org', ORG];
    blocked('az', args);
    allowed('az', args, [{ cli: 'az', args: ['pipelines', 'runs', 'list'] }]);
    // A regra de um subcomando não libera outro.
    blocked('az', ['pipelines', 'run', '--name', 'x'], [{ cli: 'az', args: ['pipelines', 'runs', 'list'] }]);
    // Uma regra vazia não libera tudo.
    blocked('az', ['boards', 'work-item', 'update', '--id', '1'], [{ cli: 'az', args: [] }]);
  });

  it('um recurso a mais do devops invoke continua só com GET e sem corpo', () => {
    const rules: PluginCliRule[] = [{ cli: 'az', invoke: { area: 'build', resources: ['timeline', 'logs'] } }];
    const invoke = (...more: string[]) => ['devops', 'invoke', '--area', 'build', '--resource', 'timeline', ...more];
    blocked('az', invoke('--http-method', 'GET'));
    allowed('az', invoke('--http-method', 'GET'), rules);
    blocked('az', invoke('--http-method', 'POST'), rules);
    blocked('az', invoke('--http-method', 'GET', '--in-file', 'x.json'), rules);
    blocked('az', ['devops', 'invoke', '--area', 'build', '--resource', 'builds', '--http-method', 'GET'], rules);
  });

  it('um host a mais do glab continua só com GET', () => {
    const rules: PluginCliRule[] = [{ cli: 'glab', hosts: ['gitlab.entrega.example'] }];
    const args = ['api', '--hostname', 'gitlab.entrega.example', 'projects/1/merge_requests'];
    blocked('glab', args);
    allowed('glab', args, rules);
    blocked('glab', [...args, '-X', 'POST'], rules);
    blocked('glab', ['api', '--hostname', 'gitlab.entrega.example', 'graphql'], rules);
  });
});

describe('createBoardCli', () => {
  const result = (over: Partial<ExecResult> = {}): ExecResult => ({ code: 0, stdout: Buffer.from(''), stderr: Buffer.from(''), timedOut: false, aborted: false, missing: false, ...over });

  function fakeExec(answer: (file: string, args: string[]) => Partial<ExecResult>) {
    const calls: { file: string; args: string[] }[] = [];
    const exec: Exec = async (file, args) => {
      calls.push({ file, args });
      return result(answer(file, args));
    };
    return { exec, calls };
  }

  it('ghWrite: manda o corpo em JSON pela entrada padrão, só para repositórios da lista de escrita', async () => {
    const inputs: (string | undefined)[] = [];
    const calls: string[][] = [];
    const exec: Exec = async (_file, args, opts) => {
      calls.push(args);
      inputs.push(opts.input);
      return result({ stdout: Buffer.from('{"html_url":"https://github.com/acme/loja-web/pull/12#issuecomment-1"}') });
    };
    let writeRepos = ['acme/loja-web'];
    const cli = createBoardCli({ gitlabHosts: () => [], githubRepos: () => ['acme/loja-web', 'acme/loja-api'], githubWriteRepos: () => writeRepos, exec, platform: 'linux' });
    expect(await cli.ghWrite('POST', 'repos/acme/loja-web/issues/12/comments', { body: 'Olá, "mundo"' })).toEqual({ html_url: 'https://github.com/acme/loja-web/pull/12#issuecomment-1' });
    expect(calls).toEqual([['api', '--method', 'POST', 'repos/acme/loja-web/issues/12/comments', '--input', '-']]);
    expect(inputs).toEqual(['{"body":"Olá, \\"mundo\\""}']);

    await expect(cli.ghWrite('POST', 'repos/acme/loja-api/issues/12/comments', { body: 'x' })).rejects.toThrow(/fora da lista de escrita/);
    writeRepos = [];
    await expect(cli.ghWrite('POST', 'repos/acme/loja-web/issues/12/comments', { body: 'x' })).rejects.toThrow(/fora da lista de escrita/);
    // Sem `githubWriteRepos`, nenhuma escrita passa.
    const plain = createBoardCli({ gitlabHosts: () => [], exec, platform: 'linux' });
    await expect(plain.ghWrite('PUT', 'repos/acme/loja-web/pulls/12/merge', {})).rejects.toBeInstanceOf(CliError);
    expect(calls).toHaveLength(1);
  });

  it('o comando bloqueado nem chega a rodar', async () => {
    const f = fakeExec(() => ({}));
    const cli = createBoardCli({ gitlabHosts: () => [HOST], exec: f.exec, platform: 'linux' });
    await expect(cli.run('az', ['boards', 'work-item', 'update', '--id', '1'])).rejects.toThrow(/somente leitura/);
    await expect(cli.run('glab', ['api', '--hostname', HOST, 'issues', '-X', 'POST'])).rejects.toBeInstanceOf(CliError);
    await expect(cli.json('git', ['push'])).rejects.toBeInstanceOf(CliError);
    expect(f.calls).toEqual([]);
  });

  it('roda o permitido e lê o JSON', async () => {
    const f = fakeExec(() => ({ stdout: Buffer.from('[{"id": 1, "title": "Ação"}]') }));
    const cli = createBoardCli({ gitlabHosts: () => [HOST], exec: f.exec, platform: 'linux' });
    expect(await cli.json('glab', ['api', '--hostname', HOST, 'issues'])).toEqual([{ id: 1, title: 'Ação' }]);
    expect(f.calls).toEqual([{ file: 'glab', args: ['api', '--hostname', HOST, 'issues'] }]);
  });

  it('saída com erro, tempo esgotado, CLI ausente e JSON inválido viram CliError', async () => {
    const mk = (r: Partial<ExecResult>) => createBoardCli({ gitlabHosts: () => [HOST], exec: fakeExec(() => r).exec, platform: 'linux' });
    const args = ['api', '--hostname', HOST, 'issues'];
    await expect(mk({ code: 1, stderr: Buffer.from('401 Unauthorized\nmais') }).run('glab', args)).rejects.toThrow(/código 1: 401 Unauthorized/);
    await expect(mk({ code: null, timedOut: true }).run('glab', args)).rejects.toThrow(/excedeu/);
    await expect(mk({ code: null, missing: true }).run('glab', args)).rejects.toThrow(/não encontrado/);
    await expect(mk({ stdout: Buffer.from('<html>') }).json('glab', args)).rejects.toThrow(/JSON válido/);
  });

  it('os hosts do GitLab são lidos a cada comando (o board.json pode mudar)', async () => {
    let hosts: string[] = [];
    const cli = createBoardCli({ gitlabHosts: () => hosts, exec: fakeExec(() => ({ stdout: Buffer.from('[]') })).exec, platform: 'linux' });
    const args = ['api', '--hostname', HOST, 'issues'];
    await expect(cli.run('glab', args)).rejects.toBeInstanceOf(CliError);
    hosts = [HOST];
    await expect(cli.run('glab', args)).resolves.toBe('[]');
  });

  it('withRules estende a allowlist só no executor do plugin', async () => {
    const f = fakeExec(() => ({ stdout: Buffer.from('[]') }));
    const core = createBoardCli({ gitlabHosts: () => [HOST], exec: f.exec, platform: 'linux' });
    const plugin = core.withRules([{ cli: 'az', args: ['pipelines', 'runs', 'list'] }]);
    const args = ['pipelines', 'runs', 'list', '--org', ORG];
    await expect(core.run('az', args)).rejects.toBeInstanceOf(CliError);
    await expect(plugin.run('az', args)).resolves.toBe('[]');
    // O que escreve continua bloqueado no executor do plugin.
    await expect(plugin.run('az', ['pipelines', 'run', '--name', 'x'])).rejects.toBeInstanceOf(CliError);
    expect(f.calls).toEqual([{ file: 'az', args }]);
  });
});

describe('firstErrorLine', () => {
  it('pula os avisos e fica com a linha do erro', () => {
    expect(firstErrorLine('DEPRECATION WARNING: a variável X saiu.\nGET https://gitlab.example.com/api/v4/projects/1: 404 Not Found')).toBe(
      'GET https://gitlab.example.com/api/v4/projects/1: 404 Not Found',
    );
    expect(firstErrorLine('WARNING: algo\r\n\r\nERROR: falhou')).toBe('ERROR: falhou');
  });
  it('só aviso: devolve o aviso; vazio: vazio', () => {
    expect(firstErrorLine('warning: só isso')).toBe('warning: só isso');
    expect(firstErrorLine('')).toBe('');
  });
});
