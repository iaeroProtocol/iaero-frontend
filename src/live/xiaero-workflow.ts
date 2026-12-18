// Every lease belongs to one observed wallet/deployment generation. Returning
// to equal addresses never makes an invalidated lease current again.
export function xiWorkflowScope() {
    let revision = 0;
    let identityRevision = 0;
    let identity: readonly unknown[] | undefined;
    return {
        observe(next: readonly unknown[]) {
            if (!identity || next.length !== identity.length || next.some((value, i) => value !== identity![i])) {
                identity = next;
                revision++;
                identityRevision++;
            }
            return identityRevision;
        },
        invalidate() { revision++; },
        capture(externalCurrent = () => true) {
            const captured = revision;
            let cancelled = false;
            return {
                current: () => !cancelled && captured === revision && externalCurrent(),
                cancel: () => { cancelled = true; },
            };
        },
    };
}
