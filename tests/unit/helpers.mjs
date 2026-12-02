import { analyze } from '../../src/core/analyze.js';

export const deployment = (extra = {}) => ({
  apiVersion: 'apps/v1',
  kind: 'Deployment',
  metadata: { name: 'web' },
  spec: {
    replicas: 2,
    selector: { matchLabels: { app: 'web' } },
    template: {
      metadata: { labels: { app: 'web' } },
      spec: {
        securityContext: { runAsNonRoot: true },
        containers: [{
          name: 'web',
          image: 'nginxinc/nginx-unprivileged:1.27',
          ports: [{ containerPort: 8080 }],
          resources: { requests: { cpu: '100m', memory: '128Mi' }, limits: { memory: '256Mi' } },
          readinessProbe: { tcpSocket: { port: 8080 } },
          livenessProbe: { tcpSocket: { port: 8080 } },
          securityContext: { allowPrivilegeEscalation: false },
          ...extra,
        }],
      },
    },
  },
});

export const toYaml = (...objs) => objs.map((o) => JSON.stringify(o)).join('\n---\n');
export const ruleIds = (text) => analyze(text).findings.map((f) => f.ruleId);
