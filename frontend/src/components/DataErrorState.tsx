import { EmptyState } from "@/components/ui/empty-state";
import { RetryButton } from "@/components/RetryButton";

interface DataErrorStateProps {
  title: string;
  message: string;
  onRetry?: () => void;
}

/** Shared error state for a view whose primary dataset failed and has no cache. */
export function DataErrorState({ title, message, onRetry }: DataErrorStateProps) {
  return (
    <EmptyState
      tone="error"
      title={title}
      description={message}
      action={onRetry ? <RetryButton onClick={onRetry} /> : undefined}
    />
  );
}
