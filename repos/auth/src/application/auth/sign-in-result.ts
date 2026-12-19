import { isOperatorEmail } from "./config/operator-access";
import { AuthUserStatus } from "src/domain/model/auth-user-status.enum";
import type { UserRecord } from "src/domain/repositories/user.repository";

export type SignInResult = {
  token: string;
  user: {
    id: number;
    name: string;
    email: string;
    image: string | null;
    /** Operador do balcão (ADR-016); o webclient mostra a leitura de ficha. */
    operator: boolean;
  };
  status: AuthUserStatus;
  pendent: string[];
  hasCreditCard: boolean;
};

export function buildSignInResult(
  user: UserRecord,
  token: string,
): SignInResult {
  const pendent =
    user.status === AuthUserStatus.PENDENT ? ["document", "phone"] : [];

  return {
    token,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      image: user.image,
      operator: isOperatorEmail(user.email),
    },
    status: user.status,
    pendent,
    hasCreditCard: false,
  };
}
