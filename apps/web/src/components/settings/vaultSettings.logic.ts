import {
  MAX_VAULT_EXPIRY_VALUE,
  type VaultExpiryDuration,
  type VaultExpiryUnit,
} from "@t3tools/contracts";
import { getLocale, mSource, msg, plural, part } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { formatExpiresInLabel, parseTimestampDate } from "../../timestampFormat";

const VAULT_SECRET_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const POSITIVE_INT_PATTERN = /^\d+$/;

export type VaultExpiryMode = "keep" | "none" | "after";

/** Why a secret name can't be used, or null; mirrors the contract so the form explains it. */
export function vaultSecretNameError(
  raw: string,
  existingNames: ReadonlyArray<string>,
  resolve: MessageResolver = mSource,
): string | null {
  const name = raw.trim();
  if (name === "") return resolve(msg("Enter a name."));
  if (name.length > 128) return resolve(msg("Use at most 128 characters."));
  if (!VAULT_SECRET_NAME_PATTERN.test(name)) {
    return resolve(msg("Use letters, digits, and underscores, not starting with a digit."));
  }
  if (existingNames.includes(name)) return resolve(msg`${{ name }} is already in the vault.`);
  return null;
}

/** Validates the numeric count when a secret is set to expire after a duration. */
export function vaultExpiryValueError(
  raw: string,
  resolve: MessageResolver = mSource,
): string | null {
  const trimmed = raw.trim();
  if (!POSITIVE_INT_PATTERN.test(trimmed)) {
    return resolve(msg("Enter a whole number greater than 0."));
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1) {
    return resolve(msg("Enter a whole number greater than 0."));
  }
  if (value > MAX_VAULT_EXPIRY_VALUE) {
    return resolve(msg`Use at most ${{ max: MAX_VAULT_EXPIRY_VALUE }}.`);
  }
  return null;
}

export function buildVaultExpiryInput(
  mode: VaultExpiryMode,
  rawValue: string,
  unit: VaultExpiryUnit,
): VaultExpiryDuration | null | undefined {
  if (mode === "keep") return undefined;
  if (mode === "none") return null;
  return { value: Number(rawValue.trim()), unit };
}

const DAY_MS = 86_400_000;

/** Compact expiry summary for vault rows and edit menus. */
export function formatVaultExpirySummary(
  isoDate: string,
  nowMs: number = Date.now(),
  resolve: MessageResolver = mSource,
): string {
  const date = parseTimestampDate(isoDate);
  if (!date) return "";
  const diffMs = date.getTime() - nowMs;
  if (diffMs <= 0) return resolve(msg("Expired"));
  if (diffMs < DAY_MS) return formatExpiresInLabel(isoDate, nowMs, resolve);
  const days = Math.ceil(diffMs / DAY_MS);
  if (days <= 30) {
    return resolve(
      msg`Expires in ${plural({ count: days }, { one: part`${{ count: days }} day`, other: part`${{ count: days }} days` })}`,
    );
  }
  const formatted = new Intl.DateTimeFormat(getLocale(), { dateStyle: "medium" }).format(date);
  return resolve(msg`Expires ${{ date: formatted }}`);
}
