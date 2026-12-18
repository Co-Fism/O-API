import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { Logger } from '@nestjs/common';
import { AddressCountryPolicyRegistry } from '../../Domain/Policies/AddressCountryPolicyRegistry.js';
import { ConfiguredCountryAddressValidationPolicy, type CountryAddressPolicyConfiguration } from '../../Domain/Policies/ConfiguredCountryAddressValidation.policy.js';
import { InvalidAddressValueException } from '../../Domain/Exceptions/InvalidAddressValue.exception.js';

/**
 * Loads immutable deployment configuration. A process restart is the activation
 * boundary; PCC can later replace this loader with a durable, authorized source.
 */
export class AddressCountryPolicyFileLoader {
  private static readonly logger = new Logger(AddressCountryPolicyFileLoader.name);

  static loadFromEnvironment(): AddressCountryPolicyRegistry {
    const directory = process.env.ADDRESS_COUNTRY_POLICY_DIR?.trim() ||
      resolve(process.cwd(), 'config', 'address-countries');
    const defaultCountryCode = process.env.ADDRESS_DEFAULT_COUNTRY_CODE?.trim().toUpperCase() || 'IR';
    return this.loadFromDirectory(directory, defaultCountryCode);
  }

  static loadFromDirectory(directory: string, defaultCountryCode = 'IR'): AddressCountryPolicyRegistry {
    const absoluteDirectory = resolve(directory);
    if (!isAbsolute(absoluteDirectory)) {
      throw new InvalidAddressValueException('countryPolicyDirectory', 'must resolve to an absolute directory');
    }
    let realDirectory: string;
    try {
      realDirectory = realpathSync(absoluteDirectory);
      if (!statSync(realDirectory).isDirectory()) throw new Error('not-directory');
    } catch {
      throw new InvalidAddressValueException('countryPolicyDirectory', 'does not exist or is not accessible');
    }

    const entries = readdirSync(realDirectory, { withFileTypes: true })
      .filter(entry => entry.name.endsWith('.json'))
      .sort((left, right) => left.name.localeCompare(right.name));
    if (entries.length === 0) {
      throw new InvalidAddressValueException('countryPolicyDirectory', 'contains no country JSON policy files');
    }

    const policies: ConfiguredCountryAddressValidationPolicy[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
      if (!entry.isFile()) {
        throw new InvalidAddressValueException('countryPolicyFile', entry.name + ' must be a regular file, not a symlink or directory');
      }
      const filePath = join(realDirectory, entry.name);
      const realFilePath = realpathSync(filePath);
      if (!realFilePath.startsWith(realDirectory + sep)) {
        throw new InvalidAddressValueException('countryPolicyFile', 'must remain inside the configured policy directory');
      }
      let parsed: unknown;
      let fileContent: Buffer;
      try {
        const fileStat = statSync(realFilePath);
        if (!fileStat.isFile() || fileStat.size > 10 * 1024 * 1024) {
          throw new Error('invalid-policy-file-size');
        }
        fileContent = readFileSync(realFilePath);
        parsed = JSON.parse(fileContent.toString('utf8')) as unknown;
      } catch {
        throw new InvalidAddressValueException('countryPolicyFile', entry.name + ' contains invalid JSON');
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new InvalidAddressValueException('countryPolicyFile', entry.name + ' must contain a JSON object');
      }
      const config = parsed as CountryAddressPolicyConfiguration;
      const expectedName = typeof config.countryCode === 'string' ? config.countryCode.toUpperCase() + '.json' : '';
      if (entry.name !== expectedName) {
        throw new InvalidAddressValueException('countryPolicyFile', 'filename must match the ISO countryCode plus .json');
      }
      if (seen.has(config.countryCode)) {
        throw new InvalidAddressValueException('countryPolicyFile', 'contains duplicate country policies');
      }
      seen.add(config.countryCode);
      if (config.enabled === false) continue;
      if (!config.fields || typeof config.fields !== 'object' || Array.isArray(config.fields)) {
        throw new InvalidAddressValueException('fields', entry.name + ' must define JSON field validation rules');
      }

      let resolvedConfig = config;
      let geographyDigest: string | null = null;
      let geographyDatasetVersion: number | null = null;
      const datasetFile = config.geography?.datasetFile;
      if (datasetFile !== undefined) {
        if (typeof datasetFile !== 'string' || datasetFile !== config.countryCode + '.json' ||
            !/^[A-Z]{2}\.json$/.test(datasetFile)) {
          throw new InvalidAddressValueException('geography.datasetFile', 'must be the matching ISO country code JSON filename');
        }
        const geographyDirectory = resolve(
          process.env.ADDRESS_COUNTRY_GEOGRAPHY_DIR?.trim() || resolve(process.cwd(), 'config', 'address-geography'),
        );
        let realGeographyDirectory: string;
        let realDatasetPath: string;
        try {
          realGeographyDirectory = realpathSync(geographyDirectory);
          if (!statSync(realGeographyDirectory).isDirectory()) throw new Error('not-directory');
          realDatasetPath = realpathSync(join(realGeographyDirectory, datasetFile));
          if (!realDatasetPath.startsWith(realGeographyDirectory + sep)) throw new Error('outside-geography-directory');
          const datasetStat = statSync(realDatasetPath);
          if (!datasetStat.isFile() || datasetStat.size > 10 * 1024 * 1024) throw new Error('invalid-geography-size');
        } catch {
          throw new InvalidAddressValueException('geography.datasetFile', 'is missing, inaccessible, or outside the configured geography directory');
        }
        let dataset: unknown;
        try {
          const datasetContent = readFileSync(realDatasetPath);
          geographyDigest = createHash('sha256').update(datasetContent).digest('hex');
          dataset = JSON.parse(datasetContent.toString('utf8')) as unknown;
        } catch {
          throw new InvalidAddressValueException('geography.datasetFile', 'contains invalid JSON');
        }
        if (!dataset || typeof dataset !== 'object' || Array.isArray(dataset)) {
          throw new InvalidAddressValueException('geography.datasetFile', 'must contain a JSON object');
        }
        const source = dataset as { countryCode?: unknown; datasetVersion?: unknown; provinces?: unknown };
        if (source.countryCode !== config.countryCode ||
            !Number.isSafeInteger(source.datasetVersion) || (source.datasetVersion as number) < 1 ||
            !Array.isArray(source.provinces)) {
          throw new InvalidAddressValueException('geography.datasetFile', 'countryCode, datasetVersion, or provinces are invalid');
        }
        geographyDatasetVersion = source.datasetVersion as number;
        resolvedConfig = {
          ...config,
          geography: {
            ...config.geography!,
            datasetVersion: source.datasetVersion as number,
            provinces: source.provinces as NonNullable<NonNullable<CountryAddressPolicyConfiguration['geography']>['provinces']>,
          },
        };
      }

      const policy = new ConfiguredCountryAddressValidationPolicy(resolvedConfig);
      policies.push(policy);
      const digest = createHash('sha256').update(fileContent!).digest('hex');
      this.logger.log({
        event: 'address.country-policy.loaded',
        countryCode: policy.countryCode,
        policyVersion: policy.policyVersion,
        configSha256: digest,
        file: entry.name,
        geographyDatasetFile: datasetFile ?? null,
        geographyDatasetVersion,
        geographySha256: geographyDigest,
      });
    }

    if (policies.length === 0) {
      throw new InvalidAddressValueException('countryPolicyDirectory', 'contains no enabled country policies');
    }
    const registry = new AddressCountryPolicyRegistry(policies, defaultCountryCode);
    this.logger.log({
      event: 'address.country-policy.registry-ready',
      defaultCountryCode: registry.getDefaultCountryCode(),
      enabledCountryCodes: registry.listRegisteredCountryCodes(),
      policyCount: policies.length,
    });
    registry.onPolicyEvent(event => this.logger.log({ event: 'address.country-policy.registry-event', ...event }));
    return registry;
  }
}
