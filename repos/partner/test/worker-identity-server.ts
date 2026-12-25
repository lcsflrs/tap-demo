import { Server, ServerCredentials, status } from '@grpc/grpc-js';
import { AuthServiceServer, AuthServiceService } from '@tap/contracts/auth/v1';

// Servidor de contrato em loopback para controlar falhas sem afetar auth.
export async function workerIdentityServer() {
  const server = new Server();
  const requests: { authSubjectId: string; deadline: number }[] = [];
  const lookup: AuthServiceServer['authSubjectExists'] = (call, reply) => {
    const { authSubjectId } = call.request;
    requests.push({ authSubjectId, deadline: Number(call.getDeadline()) });
    switch (authSubjectId) {
      case 'missing':
        return reply(null, { exists: false });
      case 'not-found':
        return reply({ code: status.NOT_FOUND });
      case 'invalid':
        return reply({ code: status.INVALID_ARGUMENT });
      case 'unavailable':
        return reply({ code: status.UNAVAILABLE });
      case 'deadline':
        return reply({ code: status.DEADLINE_EXCEEDED });
      case 'timeout':
        return;
      case 'empty':
        return reply(null, {});
      default:
        return reply(null, { exists: true });
    }
  };
  server.addService(
    { authSubjectExists: AuthServiceService.authSubjectExists },
    { authSubjectExists: lookup },
  );
  const port = await new Promise<number>((resolve, reject) => {
    server.bindAsync(
      '127.0.0.1:0',
      ServerCredentials.createInsecure(),
      (error, port) => {
        if (error) reject(error);
        else resolve(port);
      },
    );
  });
  return {
    url: `127.0.0.1:${port}`,
    requests,
    close: () => server.forceShutdown(),
  };
}
