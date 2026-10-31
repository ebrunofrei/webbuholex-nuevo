/**
 * Módulo de autenticación y sesiones para la suite E2E de Hermes.
 * Emite sesiones auténticas vía GoTrue local y sintetiza cookies oficiales mediante @supabase/ssr.
 */

import { randomBytes, randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import type { BrowserContext } from "playwright";
import type { E2EConfig, E2ETestSubject, SsrCookie } from "./types";

export async function createDisposableTestSubject(
  config: E2EConfig,
  identifier: string
): Promise<E2ETestSubject> {
  const supa = createClient(config.supabaseUrl, config.supabaseAnonKey);
  const timestamp = Date.now();
  const randomSuffix = randomUUID().replace(/-/g, "").substring(0, 8);
  const email = `hermes_e2e_${identifier}_${timestamp}_${randomSuffix}@buholex-test.local`;
  // Contraseña dinámica efímera única por ejecución (sin contraseñas fijas)
  const password = `DynPass_${randomBytes(12).toString("hex")}_!Aa9`;

  // Registro en GoTrue
  const signupRes = await supa.auth.signUp({ email, password });
  if (signupRes.error || !signupRes.data.user) {
    throw new Error(
      `Fallo en creación de usuario ${identifier} en GoTrue: ${signupRes.error?.message ?? "desconocido"}`
    );
  }

  // Inicio de sesión para emitir sesión con access_token y refresh_token
  const signinRes = await supa.auth.signInWithPassword({ email, password });
  if (signinRes.error || !signinRes.data.session) {
    throw new Error(
      `Fallo en inicio de sesión de usuario ${identifier} en GoTrue: ${signinRes.error?.message ?? "desconocido"}`
    );
  }

  const goTrueId = signinRes.data.user.id;

  // Generación oficial de cookies SSR mediante @supabase/ssr
  const cookiesList: SsrCookie[] = [];
  const ssrClient = createServerClient(config.supabaseUrl, config.supabaseAnonKey, {
    cookies: {
      getAll: () => cookiesList,
      setAll: (toSet) => {
        for (const c of toSet) {
          cookiesList.push(c);
        }
      },
    },
  });

  await ssrClient.auth.setSession(signinRes.data.session);

  return {
    email,
    password,
    goTrueId,
    cookies: cookiesList,
  };
}

export async function injectSsrCookiesIntoContext(
  context: BrowserContext,
  cookies: readonly SsrCookie[],
  domain: string = "localhost"
): Promise<void> {
  const playwrightCookies = cookies.map((c) => ({
    name: c.name,
    value: c.value,
    domain,
    path: c.options?.path ?? "/",
    httpOnly: c.options?.httpOnly ?? false,
    secure: c.options?.secure ?? false,
    sameSite: "Lax" as const,
  }));

  await context.addCookies(playwrightCookies);
}
