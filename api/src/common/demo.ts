import { ForbiddenException } from '@nestjs/common';

/**
 * Public demo accounts (see `src/demo/demo.module.ts`).
 *
 * They live on a reserved domain, so any route can tell a demo session apart from a
 * real one by the e-mail in the token, with no schema change. Nobody can register on
 * this domain: the public sign-up rejects it, and the accounts have random passwords,
 * so the only way in is the demo route.
 */
export const DEMO_EMAIL_DOMAIN = 'demo.ojanuan.app';

export const DEMO_EMAILS = {
  professional: `psicologa@${DEMO_EMAIL_DOMAIN}`,
  patient: `paciente@${DEMO_EMAIL_DOMAIN}`,
} as const;

export function isDemoEmail(email: string | null | undefined): boolean {
  return typeof email === 'string' && email.toLowerCase().endsWith(`@${DEMO_EMAIL_DOMAIN}`);
}

/**
 * Blocks changes that would break the demo for the next visitor (deleting the account,
 * changing credentials or profile, switching professional). Everything else, such as
 * sending a message or booking a session, stays allowed and is undone by the daily reset.
 */
export function assertNotDemo(email: string | null | undefined, action: string) {
  if (isDemoEmail(email)) {
    throw new ForbiddenException(`Conta de demonstração: ${action} está desativado para manter a demo igual para todos.`);
  }
}
