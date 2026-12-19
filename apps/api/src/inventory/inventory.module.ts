import { Module } from '@nestjs/common';
import { IncidentsModule } from '../incidents/incidents.module.js';
import { SilenceMonitor } from './silence-monitor.js';

/** Inventory upkeep that runs in the background: silent agent detection. */
@Module({ imports: [IncidentsModule], providers: [SilenceMonitor], exports: [SilenceMonitor] })
export class InventoryModule {}
