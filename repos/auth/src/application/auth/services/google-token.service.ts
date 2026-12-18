import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";

export type GoogleProfile = {
  email: string;
  name: string;
  image: string | null;
  googleSub: string | null;
};

/** Token de DI opcional para trocar o `fetch` (testes). */
export const GOOGLE_FETCH = "GOOGLE_FETCH";

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

const TOKENINFO_URL = "https://oauth2.googleapis.com/tokeninfo";
const USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo";
const TIMEOUT_MS = 4_000;

type TokenInfo = {
  aud?: string;
  azp?: string;
  sub?: string;
  email?: string;
  email_verified?: string | boolean;
};

type UserInfo = {
  sub?: string;
  email?: string;
  email_verified?: boolean | string;
  name?: string;
  picture?: string;
};

/**
 * Login Google com access token (ADR-012): o token precisa ter sido emitido
 * para o nosso `GOOGLE_CLIENT_ID` e o e-mail precisa estar verificado.
 * Token inválido → 400; Google fora ou login sem configuração → 503.
 */
@Injectable()
export class GoogleTokenService {
  private readonly logger = new Logger(GoogleTokenService.name);
  private readonly clientId = process.env.GOOGLE_CLIENT_ID?.trim() ?? "";
  private readonly fetchFn: FetchFn;

  constructor(@Optional() @Inject(GOOGLE_FETCH) fetchFn?: FetchFn) {
    if (!this.clientId) {
      new Logger(GoogleTokenService.name).warn(
        "GOOGLE_CLIENT_ID ausente: login Google responde 503 (ADR-012)",
      );
    }
    this.fetchFn = fetchFn ?? ((url, init) => fetch(url, init));
  }

  async profileFromAccessToken(accessToken: string): Promise<GoogleProfile> {
    const token = accessToken.trim();
    if (!token) {
      throw new BadRequestException("accessToken is required");
    }
    if (!this.clientId) {
      throw new ServiceUnavailableException("Google sign-in is not configured");
    }

    // POST com corpo de formulário: o token não aparece em URL nem em log
    // de proxy.
    const info = await this.call<TokenInfo>(TOKENINFO_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ access_token: token }).toString(),
    });
    // `aud` é o client que recebeu o token; `azp` só vale se não houver aud.
    const audience = info.aud ?? info.azp;
    if (audience !== this.clientId) {
      throw new BadRequestException("Google token was not issued for this app");
    }
    if (!isTrue(info.email_verified)) {
      throw new BadRequestException("Google email is not verified");
    }
    if (!info.email || !info.sub) {
      throw new BadRequestException("Google profile incomplete");
    }

    const profile = await this.call<UserInfo>(USERINFO_URL, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const email = info.email.toLowerCase().trim();
    if (
      profile.sub !== info.sub ||
      (profile.email ?? "").toLowerCase().trim() !== email ||
      profile.email_verified === false ||
      profile.email_verified === "false"
    ) {
      throw new BadRequestException("Google profile does not match the token");
    }
    if (!profile.name?.trim()) {
      throw new BadRequestException("Google profile incomplete");
    }

    return {
      email,
      name: profile.name.trim(),
      image: profile.picture ?? null,
      googleSub: info.sub,
    };
  }

  private async call<T>(url: string, init: RequestInit): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        ...init,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      this.logger.warn(
        `Google indisponível (${new URL(url).pathname}): ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new ServiceUnavailableException("Google sign-in unavailable");
    }
    if (res.status === 429 || res.status >= 500) {
      this.logger.warn(
        `Google respondeu ${res.status} em ${new URL(url).pathname}`,
      );
      throw new ServiceUnavailableException("Google sign-in unavailable");
    }
    if (!res.ok) {
      throw new BadRequestException("Invalid Google access token");
    }
    return (await res.json()) as T;
  }
}

function isTrue(value: string | boolean | undefined): boolean {
  return value === true || value === "true";
}
