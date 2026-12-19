import { Module } from '@nestjs/common';
import { VulnerabilityScanner } from './vulnerability-scanner.js';

/** Background checks of the inventory against vulnerability feeds. */
@Module({ providers: [VulnerabilityScanner], exports: [VulnerabilityScanner] })
export class VulnerabilitiesModule {}
