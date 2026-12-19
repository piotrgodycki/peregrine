import { describe, expect, it } from 'vitest';
import { type IncidentSnapshot, renderIncidentMessage } from './message.js';

const incident: IncidentSnapshot = {
  id: 2,
  projectId: 'shop-frontend',
  projectName: 'Shop frontend',
  serverId: 'web-2',
  ruleId: 'checkout-queue-stopped',
  severity: 'critical',
  title: 'checkout-worker is failed on web-2',
  details: { process: 'checkout-worker', status: 'failed' },
  openedAt: new Date('2026-12-19T12:02:00Z'),
  lastSeenAt: new Date('2026-12-19T12:05:00Z'),
  occurrences: 4,
};

describe('renderIncidentMessage', () => {
  it('names severity, project and problem in the subject, and how to look at it', () => {
    const { subject, text } = renderIncidentMessage('opened', incident);

    expect(subject).toBe(
      '[Peregrine] [CRITICAL] shop-frontend: checkout-worker is failed on web-2',
    );
    expect(text).toBe(
      [
        'A critical incident was opened in Shop frontend.',
        '',
        'Incident:  #2 checkout-worker is failed on web-2',
        'Severity:  critical',
        'Project:   Shop frontend (shop-frontend/web-2)',
        'Rule:      checkout-queue-stopped',
        'Opened:    2026-12-19T12:02:00Z',
        'Last seen: 2026-12-19T12:05:00Z (4× in total)',
        '',
        'Details:',
        '  process: checkout-worker',
        '  status: failed',
        '',
        'Look at it: peregrine incidents show 2',
        'Take it:    peregrine incidents ack 2 --by <you>',
        '',
        '-- ',
        'Peregrine. You get this as an owner of the project in a role the rule notifies.',
      ].join('\n'),
    );
  });

  it('says when an incident came back, got worse or was resolved', () => {
    expect(renderIncidentMessage('reopened', incident).subject).toContain('[REOPENED CRITICAL]');
    const escalated = renderIncidentMessage('escalated', { ...incident, previousSeverity: 'high' });
    expect(escalated.subject).toContain('[NOW CRITICAL]');
    expect(escalated.text).toContain('went from high to critical');

    const resolved = renderIncidentMessage('resolved', { ...incident, resolution: 'cleared' });
    expect(resolved.subject).toBe(
      '[Peregrine] [RESOLVED] shop-frontend: checkout-worker is failed on web-2',
    );
    expect(resolved.text).toContain('was resolved. The rule no longer sees the problem.');
    expect(resolved.text).not.toContain('Take it:');
  });
});
