// Aguardar a operação de I/O antes da asserção também aceita PrismaPromise.
export async function failureOf(
  operation: PromiseLike<unknown>,
): Promise<unknown> {
  try {
    await operation;
  } catch (error) {
    return error;
  }
  throw new Error('Expected operation to fail');
}
