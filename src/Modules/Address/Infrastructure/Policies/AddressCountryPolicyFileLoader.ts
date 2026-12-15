import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { Logger } from '@nestjs/common';
import { AddressCountryPolicyRegistry } from '../../Domain/Policies/AddressCountryPolicyRegistry.js';
import {
  ConfiguredCountryAddressValidationPolicy,
  type CountryAddressPolicyConfiguration,
} from '../../Domain/Policies/ConfiguredCountryAddressValidation.policy.js';
import { InvalidAddressValueException } from '../../Domain/Exceptions/InvalidAddressValue.exception.js';

type CountryPolicyFile = CountryAddressPolicyConfiguration & { geographyFile?: string };
type GeographicDatasetFile = {
  countryCode: string;
  datasetVersion: number;
  geography: NonNullable<CountryAddressPolicyConfiguration['geography']>;
};

/**
 * Loads immutable deployment configuration. A process restart is the activation
 * boundary; PCC can later replace this loader with a durable, authorized source.
 */
export class AddressCountryPolicyFileLoader {
  private static readonly logger = new Logger(AddressCountryPolicyFileLoader.name);

  static loadFromEnvironment(): AddressCountryPolicyRegistry {
    const directory = process.env.ADDRESS_COUNTRY_POLICY_DIR?.trim() ||
      resolve(process.cwd(), 'config', 'address-countries');
    const geographyDirectory = process.env.ADDRESS_GEOGRAPHY_DIR?.trim() ||
      resolve(process.cwd(), 'config', 'address-geography');
    const defaultCountryCode = process.env.ADDRESS_DEFAULT_COUNTRY_CODE?.trim().toUpperCase() || 'IR';
    return this.loadFromDirectory(directory, defaultCountryCode, geographyDirectory);
  }

  static loadFromDirectory(
    directory: string,
    defaultCountryCode = 'IR',
    geographyDirectory = resolve(process.cwd(), 'config', 'address-geography'),
  ): AddressCountryPolicyRegistry {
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
      .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
      .sort((left, right) => left.name.localeCompare(right.name));
    if (entries.length === 0) {
      throw new InvalidAddressValueException('countryPolicyDirectory', 'contains no country JSON policy files');
    }

    const policies: ConfiguredCountryAddressValidationPolicy[] = [];
    const seen = new Set<string>();
    for (const entry of entries) {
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
      const fileConfig = parsed as CountryPolicyFile;
      const expectedName = typeof fileConfig.countryCode === 'string' ? fileConfig.countryCode.toUpperCase() + '.json' : '';
      if (entry.name !== expectedName) {
        throw new InvalidAddressValueException('countryPolicyFile', 'filename must match the ISO countryCode plus .json');
      }
      if (seen.has(fileConfig.countryCode)) {
        throw new InvalidAddressValueException('countryPolicyFile', 'contains duplicate country policies');
      }
      seen.add(fileConfig.countryCode);
      if (fileConfig.enabled === false) continue;

      const { geographyFile, ...baseConfig } = fileConfig;
      let resolvedConfig: CountryAddressPolicyConfiguration = baseConfig;
      let geographyDigest: string | undefined;
      if (geographyFile !== undefined) {
        if (typeof geographyFile !== 'string' ||
            geographyFile !== fileConfig.countryCode.toUpperCase() + '.json' ||
            fileConfig.geography !== undefined) {
          throw new InvalidAddressValueException('geographyFile', 'must be the matching country filename and cannot be combined with inline geography');
        }

        let realGeographyDirectory: string;
        try {
          realGeographyDirectory = realpathSync(resolve(geographyDirectory));
          if (!statSync(realGeographyDirectory).isDirectory()) throw new Error('not-directory');
        } catch {
          throw new InvalidAddressValueException('geographyDirectory', 'does not exist or is not accessible');
        }

        const geographyPath = join(realGeographyDirectory, geographyFile);
        let realGeographyPath: string;
        let geographyContent: Buffer;
        let dataset: GeographicDatasetFile;
        try {
          realGeographyPath = realpathSync(geographyPath);
          if (!realGeographyPath.startsWith(realGeographyDirectory + sep)) throw new Error('geography-path-escape');
          const geographyStat = statSync(realGeographyPath);
          if (!geographyStat.isFile() || geographyStat.size > 10 * 1024 * 1024) throw new Error('invalid-geography-file-size');
          geographyContent = readFileSync(realGeographyPath);
          const geographyParsed = JSON.parse(geographyContent.toString('utf8')) as unknown;
          if (!geographyParsed || typeof geographyParsed !== 'object' || Array.isArray(geographyParsed)) {
            throw new Error('invalid-geography-object');
          }
          dataset = geographyParsed as GeographicDatasetFile;
        } catch {
          throw new InvalidAddressValueException('geographyFile', geographyFile + ' is missing, unsafe, or invalid JSON');
        }

        if (dataset.countryCode !== fileConfig.countryCode ||
            !Number.isSafeInteger(dataset.datasetVersion) || dataset.datasetVersion < 1 ||
            !dataset.geography || typeof dataset.geography !== 'object' || Array.isArray(dataset.geography)) {
          throw new InvalidAddressValueException('geographyFile', 'country code, dataset version, or geography payload is invalid');
        }
        resolvedConfig = {
          ...baseConfig,
          geography: { ...dataset.geography, datasetVersion: dataset.datasetVersion },
        };
        geographyDigest = createHash('sha256').update(geographyContent!).digest('hex');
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
        ...(resolvedConfig.geography?.datasetVersion !== undefined
          ? { geographyDatasetVersion: resolvedConfig.geography.datasetVersion }
          : {}),
        ...(geographyDigest ? { geographySha256: geographyDigest, geographyFile } : {}),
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
