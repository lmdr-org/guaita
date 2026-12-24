import type { KubeObject } from '$lib/kube/types';
import type { DemoCluster } from './cluster';
import { isReady } from './controllers';

/**
 * What there is to find in the harbour cluster.
 *
 * The clue is what the home screen gives you; the cause is for the reader of
 * this file and for the tests. `repaired` looks at the outcome and never at
 * how it was reached: scaling the planner down and cordoning its node are two
 * answers, and both count.
 */

export type Fault = {
	id: string;
	/** Shown to the visitor: the symptom, without the answer. */
	clue: string;
	/** Shown once repaired. */
	answer: string;
	repaired(cluster: DemoCluster): boolean;
};

const deploymentReady = (cluster: DemoCluster, namespace: string, name: string): boolean => {
	const found = cluster.store.get('apps/deployments', namespace, name);
	const desired: number = found?.spec.replicas ?? 1;
	if (!found || desired === 0) return false;
	const pods = cluster.store
		.list('/pods', namespace)
		.filter((p) => p.metadata.labels?.['app.kubernetes.io/name'] === name);
	return found.status?.readyReplicas >= desired && pods.every(isReady);
};

const reads = (object: KubeObject | undefined): boolean => !!object && isReady(object);

export const FAULTS: Fault[] = [
	{
		id: 'ledger',
		clue: 'payments cannot close its books: ledger keeps restarting',
		answer: 'ledger needs about 310 MiB, its limit was 256',
		repaired: (c) => deploymentReady(c, 'payments', 'ledger')
	},
	{
		id: 'seatmap',
		clue: 'this morning’s seatmap release never went out',
		answer: 'the tag read 1.9.O, with a letter: 1.9.0 is the one that was pushed',
		repaired: (c) => deploymentReady(c, 'booking', 'seatmap')
	},
	{
		id: 'mailer',
		clue: 'no notice has left since the mailer was redeployed',
		answer: 'its ExternalSecret asked for smtp-pasword',
		repaired: (c) => deploymentReady(c, 'notices', 'mailer')
	},
	{
		id: 'import',
		clue: 'the timetable import has not found a place to run',
		answer: 'it asked for 6 cores, and no node has more than 4',
		repaired: (c) => deploymentReady(c, 'timetable', 'import')
	},
	{
		id: 'photos',
		clue: 'crew photos wait for a disk',
		answer: 'no StorageClass was marked as the default one',
		repaired: (c) => deploymentReady(c, 'crew', 'photos')
	},
	{
		id: 'certificate',
		clue: 'the tide tables site has no certificate',
		answer: 'the certificate was for tidse, the site is at tides',
		repaired: (c) => reads(c.store.get('cert-manager.io/certificates', 'timetable', 'planner-tls'))
	},
	{
		id: 'kestrel',
		clue: 'the alerting upgrade was refused',
		answer: 'replicaCount was "two", the chart wants a number',
		repaired: (c) =>
			reads(c.store.get('helm.toolkit.fluxcd.io/helmreleases', 'monitoring', 'kestrel'))
	},
	{
		id: 'pressure',
		clue: 'one node is running out of memory',
		answer: 'two planners shared quay-2, the smallest of the three workers',
		repaired: (c) =>
			c.store
				.list('/nodes')
				.every((n) =>
					(n.status.conditions as Array<{ type: string; status: string }>).every(
						(x) => x.type !== 'MemoryPressure' || x.status === 'False'
					)
				)
	},
	{
		id: 'digest',
		clue: 'last night’s newsletter job gave up',
		answer: 'it could not reach the mailer; delete the failed run, the next one is tonight',
		repaired: (c) => !c.store.list('batch/jobs', 'notices').some((j) => j.status?.failed)
	}
];
