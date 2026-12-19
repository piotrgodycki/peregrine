import { Module } from '@nestjs/common';
import { IncidentsModule } from '../incidents/incidents.module.js';
import { VulnerabilityScanner } from './vulnerability-scanner.js';

/** Background checks of the inventory against vulnerability feeds. */
@Module({
  imports: [IncidentsModule],
  providers: [VulnerabilityScanner],
  exports: [VulnerabilityScanner],
})
export class VulnerabilitiesModule {}
