import { explainCron } from './cron.js';
import { containersOf, formatLabels, get, isObject, nameOf, namespaceOf, podLabels } from './k8s.js';
import { ingressBackends } from './rules.js';

const WHAT_IS = {
  Deployment: 'A Deployment keeps a fixed number of identical Pods running and replaces them gradually when you change it. It is the usual way to run a stateless app.',
  StatefulSet: 'A StatefulSet runs Pods that keep a stable name and their own storage, in order. It is used for databases and other stateful apps.',
  DaemonSet: 'A DaemonSet runs one copy of a Pod on every node. It is used for log collectors and monitoring agents.',
  ReplicaSet: 'A ReplicaSet keeps a number of Pods running. You rarely write one yourself: Deployments create them for you.',
  Pod: 'A Pod is the smallest thing Kubernetes runs: one or more containers sharing a network address. Bare Pods are not restarted if their node dies, so apps usually use a Deployment instead.',
  Job: 'A Job runs Pods until a task finishes successfully, then stops.',
  CronJob: 'A CronJob creates a Job on a schedule, like cron on Linux.',
  Service: 'A Service gives a group of Pods one stable name and IP address and spreads traffic across them, even as Pods come and go.',
  Ingress: 'An Ingress routes HTTP traffic from outside the cluster to Services, based on host name and URL path. It needs an ingress controller (such as ingress-nginx) installed in the cluster.',
  ConfigMap: 'A ConfigMap stores non-secret settings that Pods read as environment variables or files.',
  Secret: 'A Secret stores sensitive values such as passwords and tokens, which Pods read as environment variables or files.',
  HorizontalPodAutoscaler: 'A HorizontalPodAutoscaler (HPA) adds or removes Pods automatically based on load.',
  PersistentVolumeClaim: 'A PersistentVolumeClaim (PVC) asks the cluster for storage that survives Pod restarts.',
  Namespace: 'A Namespace is a folder for resources. Names only need to be unique inside one namespace.',
  PodDisruptionBudget: 'A PodDisruptionBudget limits how many Pods can be taken down at once during voluntary disruptions such as node upgrades.',
};

const GLOSSARY = [
  ['*', 'apiVersion', 'Which version of the Kubernetes API defines this object.'],
  ['*', 'kind', 'The type of object.'],
  ['*', 'metadata.name', 'The object’s name, unique per kind within its namespace.'],
  ['*', 'metadata.namespace', 'The namespace it lives in. Omitted means “default” (or the one you pass to kubectl -n).'],
  ['*', 'metadata.labels', 'Key/value tags. Other objects find this one by its labels.'],
  ['*', 'metadata.annotations', 'Extra notes for tools; not used for selection.'],
  ['*', 'spec.replicas', 'How many identical Pods to keep running.'],
  ['*', 'spec.selector', 'How the controller recognises the Pods it owns.'],
  ['*', 'spec.selector.matchLabels', 'Pods with all of these labels belong to this object. Must match the Pod template labels.'],
  ['*', 'spec.strategy', 'How Pods are replaced during an update (RollingUpdate by default).'],
  ['*', 'spec.template', 'The blueprint for every Pod this object creates.'],
  ['*', 'spec.template.metadata.labels', 'Labels stamped on every Pod. Services and selectors use them to find the Pods.'],
  ['*', 'spec.template.spec.containers', 'The containers that run inside each Pod.'],
  ['*', '*containers[].name', 'The container’s name, used in logs and kubectl exec.'],
  ['*', '*containers[].image', 'The container image to run. Pin a version tag.'],
  ['*', '*containers[].ports', 'Ports the app listens on. Informational, but Services and probes refer to them.'],
  ['*', '*containers[].env', 'Environment variables passed to the app.'],
  ['*', '*containers[].envFrom', 'Load every key of a ConfigMap or Secret as environment variables.'],
  ['*', '*containers[].resources.requests', 'Guaranteed CPU and memory. The scheduler uses it to pick a node.'],
  ['*', '*containers[].resources.limits', 'The most CPU and memory the container may use. Above the memory limit it is killed (OOMKilled).'],
  ['*', '*containers[].readinessProbe', 'Check that decides when the Pod may receive traffic.'],
  ['*', '*containers[].livenessProbe', 'Check that restarts the container if it stops responding.'],
  ['*', '*containers[].startupProbe', 'Gives slow-starting apps time before the other probes begin.'],
  ['*', '*containers[].securityContext', 'Security settings such as running as non-root.'],
  ['*', '*containers[].volumeMounts', 'Where volumes appear inside the container’s filesystem.'],
  ['*', '*.spec.volumes', 'Storage the Pod can mount: ConfigMaps, Secrets, PVCs or scratch space.'],
  ['*', '*.spec.securityContext', 'Security settings applied to every container in the Pod.'],
  ['*', '*.spec.initContainers', 'Containers that run to completion before the main containers start.'],
  ['Service', 'spec.type', 'ClusterIP (inside the cluster only), NodePort (a port on every node) or LoadBalancer (a cloud load balancer).'],
  ['Service', 'spec.selector', 'Traffic goes to Pods with all of these labels.'],
  ['Service', 'spec.ports', 'Which ports the Service exposes and where it forwards them.'],
  ['Service', 'spec.ports[].port', 'The port clients connect to on the Service.'],
  ['Service', 'spec.ports[].targetPort', 'The port on the Pod that receives the traffic. Defaults to port.'],
  ['Service', 'spec.ports[].nodePort', 'For NodePort/LoadBalancer: the port opened on every node (30000–32767).'],
  ['Ingress', 'spec.ingressClassName', 'Which ingress controller should handle this Ingress.'],
  ['Ingress', 'spec.rules', 'Host and path rules that decide which Service gets a request.'],
  ['Ingress', 'spec.rules[].host', 'Only requests for this host name match.'],
  ['Ingress', 'spec.rules[].http.paths[].pathType', 'How the path is matched: Prefix, Exact or ImplementationSpecific.'],
  ['Ingress', 'spec.tls', 'HTTPS certificates, read from a Secret.'],
  ['ConfigMap', 'data', 'The settings, as key/value pairs.'],
  ['Secret', 'type', 'Opaque means generic key/value data.'],
  ['Secret', 'data', 'Values encoded in base64 (encoded, not encrypted).'],
  ['Secret', 'stringData', 'Plain-text values that Kubernetes encodes into data for you.'],
  ['HorizontalPodAutoscaler', 'spec.scaleTargetRef', 'The workload this autoscaler resizes.'],
  ['HorizontalPodAutoscaler', 'spec.minReplicas', 'Never scale below this many Pods.'],
  ['HorizontalPodAutoscaler', 'spec.maxReplicas', 'Never scale above this many Pods.'],
  ['HorizontalPodAutoscaler', 'spec.metrics', 'What to measure when deciding to scale.'],
  ['CronJob', 'spec.schedule', 'When to run, in cron format: minute hour day-of-month month day-of-week.'],
  ['CronJob', 'spec.concurrencyPolicy', 'What to do if the previous run is still going: Allow, Forbid or Replace.'],
  ['*', 'spec.backoffLimit', 'How many times to retry a failed Job before giving up (default 6).'],
  ['*', '*restartPolicy', 'Whether containers restart when they exit: Always, OnFailure or Never.'],
  ['PersistentVolumeClaim', 'spec.accessModes', 'ReadWriteOnce: one node can mount it. ReadWriteMany: many nodes can.'],
  ['PersistentVolumeClaim', 'spec.resources.requests.storage', 'How much storage to ask for.'],
  ['PersistentVolumeClaim', 'spec.storageClassName', 'Which kind of storage to provision.'],
];

function normalise(path) {
  return path.map((k) => (typeof k === 'number' ? '[]' : `.${k}`)).join('').replace(/^\./, '').replace(/\.\[\]/g, '[]');
}

function matchesPattern(pattern, normalised) {
  if (pattern.startsWith('*')) return normalised.endsWith(pattern.slice(1)) && pattern.length > 1;
  return pattern === normalised;
}

function preview(value) {
  if (Array.isArray(value)) return `${value.length} item${value.length === 1 ? '' : 's'}`;
  if (isObject(value)) {
    const keys = Object.keys(value);
    return keys.length <= 3 ? keys.map((k) => (isObject(value[k]) || Array.isArray(value[k]) ? k : `${k}: ${value[k]}`)).join(', ') : `${keys.length} keys`;
  }
  const s = String(value);
  return s.length > 48 ? `${s.slice(0, 45)}…` : s;
}

/** Lists the fields present in the object that the glossary can explain, in document order. */
export function annotateFields(obj, { limit = 60 } = {}) {
  const out = [];
  const seen = new Set();
  const walk = (value, path) => {
    if (out.length >= limit) return;
    if (path.length > 0) {
      const norm = normalise(path);
      const entry = GLOSSARY.find(([kind, pattern]) => (kind === '*' || kind === obj.kind) && matchesPattern(pattern, norm));
      if (entry && !seen.has(`${norm}|${JSON.stringify(path.filter((k) => typeof k === 'number'))}`)) {
        seen.add(`${norm}|${JSON.stringify(path.filter((k) => typeof k === 'number'))}`);
        out.push({ path: path.map((k) => (typeof k === 'number' ? `[${k}]` : k)).join('.').replace(/\.\[/g, '['), value: preview(value), meaning: entry[2] });
      }
    }
    if (Array.isArray(value)) value.forEach((v, i) => walk(v, [...path, i]));
    else if (isObject(value) && path.length < 12) Object.keys(value).forEach((k) => walk(value[k], [...path, k]));
  };
  walk(obj, []);
  return out;
}

export function describeCpu(q) {
  if (q === undefined) return null;
  const s = String(q);
  const cores = s.endsWith('m') ? Number(s.slice(0, -1)) / 1000 : Number(s);
  if (!Number.isFinite(cores)) return s;
  return `${s} CPU (${cores} core${cores === 1 ? '' : 's'})`;
}

function describeContainer(c) {
  const parts = [`runs ${c.image ? `the image ${c.image}` : 'no image (missing!)'}`];
  const ports = (Array.isArray(c.ports) ? c.ports : []).filter(isObject).map((p) => p.containerPort).filter((p) => p !== undefined);
  if (ports.length) parts.push(`listens on port${ports.length > 1 ? 's' : ''} ${ports.join(', ')}`);
  const req = get(c, ['resources', 'requests'], {}) || {};
  const lim = get(c, ['resources', 'limits'], {}) || {};
  if (req.cpu || req.memory) parts.push(`is guaranteed ${[req.cpu && describeCpu(req.cpu), req.memory && `${req.memory} of memory`].filter(Boolean).join(' and ')}`);
  if (lim.memory) parts.push(`is restarted if it uses more than ${lim.memory} of memory`);
  const env = Array.isArray(c.env) ? c.env.length : 0;
  if (env) parts.push(`gets ${env} environment variable${env > 1 ? 's' : ''}`);
  const last = parts.pop();
  const joined = parts.length === 0 ? last : parts.length === 1 ? `${parts[0]} and ${last}` : `${parts.join(', ')}, and ${last}`;
  return `Container “${c.name || 'unnamed'}” ${joined}.`;
}

/** Plain-English explanation of a single resource. */
export function explainResource(obj) {
  const kind = obj.kind;
  const name = nameOf(obj);
  const ns = namespaceOf(obj);
  const sentences = [];

  if (['Deployment', 'StatefulSet', 'ReplicaSet'].includes(kind)) {
    const r = get(obj, ['spec', 'replicas']);
    sentences.push(`Keeps ${r === undefined ? '1 Pod (the default, since replicas is not set)' : `${r} Pod${Number(r) === 1 ? '' : 's'}`} running.`);
  }
  if (kind === 'DaemonSet') sentences.push('Runs one Pod on every node.');
  if (kind === 'CronJob') {
    const schedule = get(obj, ['spec', 'schedule']);
    const plain = explainCron(schedule);
    sentences.push(plain ? `${plain} Schedule: “${schedule}”.` : `Runs on the schedule “${schedule}”.`);
  }
  if (kind === 'Job') sentences.push(`Retries up to ${get(obj, ['spec', 'backoffLimit'], 6)} times if it fails.`);
  if (containersOf(obj).length) {
    const labels = podLabels(obj);
    if (kind !== 'Pod' && Object.keys(labels).length) sentences.push(`Every Pod it creates is labeled ${formatLabels(labels)}.`);
    containersOf(obj).forEach(({ container }) => sentences.push(describeContainer(container)));
  }
  if (kind === 'Service') {
    const type = get(obj, ['spec', 'type'], 'ClusterIP');
    const where = {
      ClusterIP: `reachable only inside the cluster, at ${name}.${ns}.svc.cluster.local`,
      NodePort: 'reachable on a port of every node’s IP address',
      LoadBalancer: 'exposed to the internet through a cloud load balancer',
      ExternalName: `an alias for the external host ${get(obj, ['spec', 'externalName'], '?')}`,
    }[type] || type;
    sentences.push(`Type ${type}: ${where}.`);
    const sel = get(obj, ['spec', 'selector']);
    if (isObject(sel)) sentences.push(`Sends traffic to Pods labeled ${formatLabels(sel)}.`);
    (get(obj, ['spec', 'ports'], []) || []).filter(isObject).forEach((p) => {
      sentences.push(`Port ${p.port} → port ${p.targetPort !== undefined ? p.targetPort : p.port} on the Pods${p.nodePort ? ` (node port ${p.nodePort})` : ''}.`);
    });
  }
  if (kind === 'Ingress') {
    (get(obj, ['spec', 'rules'], []) || []).filter(isObject).forEach((rule) => {
      (get(rule, ['http', 'paths'], []) || []).filter(isObject).forEach((p) => {
        const b = ingressBackends({ spec: { rules: [{ http: { paths: [p] } }] } })[0];
        if (b) sentences.push(`Requests to ${rule.host || 'any host'}${p.path || '/'} go to Service “${b.service}” on port ${b.portName || b.portNumber}.`);
      });
    });
    if (get(obj, ['spec', 'tls'])) sentences.push('Serves HTTPS using the certificate in the TLS Secret.');
  }
  if (kind === 'HorizontalPodAutoscaler') {
    const ref = get(obj, ['spec', 'scaleTargetRef'], {}) || {};
    const metrics = get(obj, ['spec', 'metrics'], []) || [];
    const cpu = metrics.find((m) => get(m, ['resource', 'name']) === 'cpu');
    const pct = get(cpu, ['resource', 'target', 'averageUtilization']) ?? get(obj, ['spec', 'targetCPUUtilizationPercentage']) ?? 80;
    sentences.push(`Keeps ${ref.kind} “${ref.name}” between ${get(obj, ['spec', 'minReplicas'], 1)} and ${get(obj, ['spec', 'maxReplicas'], '?')} Pods, adding Pods when average CPU use is above ${pct}% of what they requested.`);
  }
  if (kind === 'ConfigMap' || kind === 'Secret') {
    const keys = [...Object.keys(isObject(obj.data) ? obj.data : {}), ...Object.keys(isObject(obj.stringData) ? obj.stringData : {})];
    sentences.push(keys.length ? `Holds ${keys.length} key${keys.length > 1 ? 's' : ''}: ${keys.join(', ')}.` : 'Holds no keys yet.');
  }
  if (kind === 'PersistentVolumeClaim') {
    sentences.push(`Requests ${get(obj, ['spec', 'resources', 'requests', 'storage'], 'an unspecified amount of')} storage (${(get(obj, ['spec', 'accessModes'], []) || []).join(', ') || 'no access mode'}).`);
  }

  return {
    kind,
    name,
    namespace: ns,
    whatIs: WHAT_IS[kind] || `${kind} is a resource type this tool does not explain in detail yet.`,
    sentences,
    fields: annotateFields(obj),
  };
}
