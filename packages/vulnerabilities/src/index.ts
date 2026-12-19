export {
  type Advisory,
  type AdvisorySeverity,
  type AffectedPackage,
  fixedVersions,
  parseAdvisory,
} from './advisory.js';
export { cvss3BaseScore, type CvssSeverity, severityFromScore } from './cvss.js';
export {
  createOsvClient,
  type OsvClient,
  type OsvClientOptions,
  OsvError,
  osvEcosystem,
  type PackageQuery,
  type VulnerabilityRef,
} from './osv-client.js';
