import { IntegrationDefinition } from './types';

/**
 * The integrations: plugins with no type of their own, which attach to the items of the
 * others (see IntegrationDefinition). They live in plugins/<id>/ like any plugin, but stay
 * out of the registry, whose every entry is something a collection can hold.
 */
const integrations = new Map<string, IntegrationDefinition>();

export function registerIntegration(integration: IntegrationDefinition): void {
  integrations.set(integration.id, integration);
}

/** The variables an integration still waits for, none when it can run. */
export function missingEnvKeys(integration: IntegrationDefinition): string[] {
  return (integration.requiredEnvKeys || []).filter(key => !process.env[key]);
}

/** Those with everything they need. The others do nothing at all until they have it. */
export function activeIntegrations(): IntegrationDefinition[] {
  return [...integrations.values()].filter(i => missingEnvKeys(i).length === 0);
}

export function describeIntegrations(): string[] {
  return [...integrations.values()].map(i => {
    const missing = missingEnvKeys(i);
    return missing.length ? `${i.id} (off, needs ${missing.join(', ')})` : i.id;
  });
}
