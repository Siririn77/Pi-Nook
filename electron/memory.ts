/**
 * Electron IPC layer for indexed memory (docs + SQLite facts).
 * The actual schema/CRUD/migration lives in agent/extensions/memory-db.ts and
 * is bundled into the main process by esbuild.
 */

import {
	addFact,
	closeMemoryDb,
	deleteFact,
	getFact,
	getMemoryIndexInfo,
	initializeMemory,
	listDocs,
	listFacts,
	memoryDbPath,
	memoryDir,
	readDoc,
	searchFacts,
	updateFact,
	writeDoc,
	type AddFactInput,
	type MemoryDocInfo,
	type MemoryFact,
	type MemoryFactSummary,
	type MemoryIndexInfo,
	type MemorySearchResult,
	type UpdateFactPatch,
} from "../agent/extensions/memory-db.ts";

export type {
	AddFactInput,
	MemoryDocInfo,
	MemoryFact,
	MemoryFactSummary,
	MemoryIndexInfo,
	MemorySearchResult,
	UpdateFactPatch,
};

export function memoryRoot(agentDir: string): string {
	return memoryDir(agentDir);
}

export function memoryDatabasePath(agentDir: string): string {
	return memoryDbPath(agentDir);
}

export function initializeMemoryStore(agentDir: string): { migrated: number; archiveDir: string | null; schemaVersion: number } {
	return initializeMemory(agentDir);
}

export function closeMemoryStore(agentDir?: string): void {
	closeMemoryDb(agentDir);
}

export function listMemory(agentDir: string): MemoryDocInfo[] {
	initializeMemory(agentDir);
	return listDocs(agentDir);
}

export function readMemory(agentDir: string, name: string) {
	return readDoc(agentDir, String(name));
}

export function writeMemory(agentDir: string, name: string, content: string): MemoryDocInfo {
	initializeMemory(agentDir);
	return writeDoc(agentDir, String(name), String(content ?? ""));
}

export function listMemoryFacts(agentDir: string, options: { tag?: string; limit?: number } = {}): MemoryFactSummary[] {
	initializeMemory(agentDir);
	return listFacts(agentDir, options);
}

export function getMemoryFact(agentDir: string, id: string): MemoryFact | null {
	initializeMemory(agentDir);
	return getFact(agentDir, String(id));
}

export function searchMemoryFacts(agentDir: string, query: string, limit = 20): MemorySearchResult[] {
	initializeMemory(agentDir);
	return searchFacts(agentDir, String(query ?? ""), limit);
}

export function addMemoryFact(agentDir: string, input: AddFactInput): MemoryFact {
	initializeMemory(agentDir);
	return addFact(agentDir, input);
}

export function updateMemoryFact(agentDir: string, id: string, patch: UpdateFactPatch): MemoryFact {
	initializeMemory(agentDir);
	return updateFact(agentDir, String(id), patch);
}

export function deleteMemoryFact(agentDir: string, id: string): boolean {
	initializeMemory(agentDir);
	return deleteFact(agentDir, String(id));
}

export function memoryIndexInfo(agentDir: string): MemoryIndexInfo {
	initializeMemory(agentDir);
	return getMemoryIndexInfo(agentDir);
}
