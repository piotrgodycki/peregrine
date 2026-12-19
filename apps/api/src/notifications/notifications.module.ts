import { Module } from '@nestjs/common';
import { NotificationDispatcher } from './notification-dispatcher.js';

/** Delivers messages about incidents to their owners. */
@Module({ providers: [NotificationDispatcher], exports: [NotificationDispatcher] })
export class NotificationsModule {}
