function once(disposer) {
    let armed = true;
    return () => {
        if (!armed)
            return;
        armed = false;
        disposer();
    };
}
export class EffectScope {
    disposers = [];
    disposed = false;
    add(disposer) {
        const guarded = once(disposer);
        if (this.disposed) {
            guarded();
            return guarded;
        }
        this.disposers.push(guarded);
        return guarded;
    }
    dispose() {
        if (this.disposed)
            return;
        this.disposed = true;
        const errors = [];
        for (const disposer of this.disposers.reverse()) {
            try {
                disposer();
            }
            catch (error) {
                errors.push(error);
            }
        }
        this.disposers.length = 0;
        if (errors.length > 0) {
            throw new AggregateError(errors, "One or more component effects could not be disposed");
        }
    }
}
