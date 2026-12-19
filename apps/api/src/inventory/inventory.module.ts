import { Module } from '@nestjs/common';
import { SilenceMonitor } from './silence-monitor.js';

/** Inventory upkeep that runs in the background: silent agent detection. */
@Module({ providers: [SilenceMonitor], exports: [SilenceMonitor] })
export class InventoryModule {}
