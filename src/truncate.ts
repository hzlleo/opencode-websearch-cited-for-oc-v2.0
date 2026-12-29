export function truncateForError(text: string, limit = 8192): string {
	if (text.length <= limit) {
		return text;
	}
	return `${text.slice(0, limit)}...[truncated ${text.length - limit} chars]`;
}
