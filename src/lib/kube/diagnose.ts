import { age } from './format';
import type { KubeObject } from './types';

/**
 * What is wrong, and what to do about it.
 *
 * The status of a broken object is rarely the problem: `Pending` is a symptom
 * whose cause is a missing volume, an unschedulable node or an image that will
 * not pull — three different afternoons. These rules read the evidence the
 * apiserver already carries and say which one it is.
 *
 * Deliberately conservative. A rule that fires on a guess trains you to ignore
 * the panel, so each one keys on a reason string Kubernetes actually sets, and
 * anything unrecognised produces nothing rather than a plausible-sounding
 * guess.
 */

export type Diagnosis = {
	/** One sentence: what is actually happening. */
	title: string;
	/** Why it happens, when that is not obvious from the title. */
	detail?: string;
	/** What to do next, most useful first. */
	actions: string[];
	tone: 'error' | 'warn';
};

type ContainerStatus = {
	name: string;
	ready?: boolean;
	restartCount?: number;
	state?: {
		waiting?: { reason?: string; message?: string };
		terminated?: { reason?: string; exitCode?: number };
	};
	lastState?: { terminated?: { reason?: string; exitCode?: number; finishedAt?: string } };
};

type Condition = { type: string; status: string; reason?: string; message?: string };

const conditions = (object: KubeObject): Condition[] =>
	(object.status?.conditions ?? []) as Condition[];

function podDiagnoses(pod: KubeObject): Diagnosis[] {
	const out: Diagnosis[] = [];
	const phase: string = pod.status?.phase ?? '';
	const statuses = [
		...((pod.status?.initContainerStatuses ?? []) as ContainerStatus[]),
		...((pod.status?.containerStatuses ?? []) as ContainerStatus[])
	];

	if (pod.metadata.deletionTimestamp) {
		out.push({
			tone: 'warn',
			title: `Terminating since ${age(pod.metadata.deletionTimestamp)}`,
			detail:
				'A pod that will not go away is usually waiting on a preStop hook, a ' +
				'finalizer, or a volume the kubelet cannot unmount.',
			actions: [
				'Check the finalizers under metadata in the YAML tab',
				'Look for the unmount error in the events below',
				'Force removal with --grace-period=0 --force only once the cause is known'
			]
		});
	}

	for (const c of statuses) {
		const waiting = c.state?.waiting?.reason;
		const message = c.state?.waiting?.message;

		if (waiting === 'CrashLoopBackOff') {
			const exit = c.lastState?.terminated;
			out.push({
				tone: 'error',
				title: `${c.name} is crash-looping`,
				detail: exit
					? `Last exit ${exit.exitCode}${exit.reason ? ` (${exit.reason})` : ''}. The kubelet is now backing off between restarts.`
					: 'The kubelet is backing off between restarts.',
				actions: [
					'Read the Logs tab with Previous enabled — the failing run is the one before this',
					exit?.exitCode === 137
						? 'Exit 137 is a kill: check the memory limit below, not the code'
						: 'Check the command and arguments in the YAML tab',
					'Check that the config and secrets it mounts exist and hold what it expects'
				]
			});
		}

		if (waiting === 'ImagePullBackOff' || waiting === 'ErrImagePull') {
			out.push({
				tone: 'error',
				title: `${c.name}: the image cannot be pulled`,
				detail: message?.slice(0, 200),
				actions: [
					'Check the tag exists in the registry',
					'Check imagePullSecrets on the pod and that the secret is in this namespace',
					'A private registry needs the node to trust its certificate'
				]
			});
		}

		if (waiting === 'CreateContainerConfigError') {
			out.push({
				tone: 'error',
				title: `${c.name}: a referenced config or secret is missing`,
				detail: message?.slice(0, 200),
				actions: [
					'Check every configMapKeyRef and secretKeyRef in the YAML tab',
					'A key absent from an existing Secret fails the same way as a missing Secret',
					'If an ExternalSecret feeds it, check that it is Ready'
				]
			});
		}

		// An OOM kill in the previous run explains a restart count nothing else does.
		const lastExit = c.lastState?.terminated;
		if (lastExit?.reason === 'OOMKilled') {
			out.push({
				tone: 'warn',
				title: `${c.name} was killed for using too much memory`,
				detail: lastExit.finishedAt ? `Last time ${age(lastExit.finishedAt)} ago.` : undefined,
				actions: [
					'Compare live usage with the limit in Containers above',
					'Raise the memory limit, or find what grows unbounded',
					'A limit far below the request is a misconfiguration in itself'
				]
			});
		}
	}

	if (phase === 'Pending') {
		const unschedulable = conditions(pod).find(
			(c) => c.type === 'PodScheduled' && c.status === 'False'
		);
		out.push({
			tone: 'error',
			title: 'Pending: no node has taken this pod',
			detail: unschedulable?.message?.slice(0, 240),
			actions: [
				'Read the scheduler message above — it names the constraint',
				'Insufficient cpu/memory: check the cluster resources panel on Health',
				'Check nodeSelector, affinity and tolerations against the node labels and taints',
				'A pod waiting on a volume stays Pending until its PVC is Bound'
			]
		});
	}

	return out;
}

function pvcDiagnoses(pvc: KubeObject): Diagnosis[] {
	const out: Diagnosis[] = [];

	if (pvc.metadata.deletionTimestamp) {
		out.push({
			tone: 'warn',
			title: `Terminating since ${age(pvc.metadata.deletionTimestamp)}`,
			detail:
				'A claim still used by a pod keeps the `kubernetes.io/pvc-protection` ' +
				'finalizer and waits, by design, rather than taking the volume away from ' +
				'something that is running.',
			actions: [
				'Find who still mounts it: the pods list, filtered on this namespace',
				'Delete or scale down that workload — the claim then goes on its own',
				'Removing the finalizer by hand orphans the volume: do it last, knowingly'
			]
		});
	}

	if (pvc.status?.phase === 'Pending') {
		out.push({
			tone: 'error',
			title: 'Pending: no volume has been provisioned',
			actions: [
				'Check the storageClassName exists and has a running provisioner',
				'Read the events below — the provisioner explains its refusal there',
				'A WaitForFirstConsumer class stays Pending until a pod mounts it, which is normal'
			]
		});
	}

	return out;
}

/** Flux and anything else that reports through a `Ready` condition. */
function readyConditionDiagnoses(object: KubeObject): Diagnosis[] {
	const ready = conditions(object).find((c) => c.type === 'Ready');
	if (!ready || ready.status === 'True') return [];

	// Reconciling is a transient state, not a failure.
	if (/progress|reconcil/i.test(ready.reason ?? '')) return [];

	const actions = ['Read the message above: it is the controller’s own words'];
	if (object.spec?.suspend === true) {
		actions.unshift('This object is suspended — resume it from the actions menu');
	}
	if (/kustomization|helmrelease/i.test(object.kind ?? '')) {
		actions.push('Reconcile now from the actions menu once the cause is fixed');
		actions.push('Check its source is Ready: a stale GitRepository fails everything under it');
	}

	return [
		{
			tone: 'error',
			title: ready.reason ? `Not ready: ${ready.reason}` : 'Not ready',
			detail: ready.message?.slice(0, 300),
			actions
		}
	];
}

export function diagnose(object: KubeObject): Diagnosis[] {
	switch (object.kind) {
		case 'Pod':
			return podDiagnoses(object);
		case 'PersistentVolumeClaim':
			return pvcDiagnoses(object);
		default:
			return readyConditionDiagnoses(object);
	}
}
