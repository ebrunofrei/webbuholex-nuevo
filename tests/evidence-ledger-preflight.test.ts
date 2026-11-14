import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  runOfflinePreflight,
  evaluateOfflinePreflightForTest,
  evaluateRepoStateForTest,
  validateOperationalRepoState,
  validateRepoState,
  validateWindowsIdentity,
  validatePostmasterProcess,
  validatePortListeners,
  validateConfigurationHashes,
  validateCertificates,
  validateEnvironmentVariables,
  EvidenceLedgerPreflightError,
  AUDITED_BASE_HEAD,
  EXPECTED_HEAD,
  EXPECTED_POSTGRESQL_CONF_HASH,
  EXPECTED_PG_HBA_CONF_HASH,
  EXPECTED_MIGRATION_HASHES,
  EXPECTED_POSTGRES_EXE,
  EXPECTED_REPO_ROOT,
  DEFAULT_DATA_DIR,
} from '../scripts/evidence-ledger-preflight-offline.mjs';

import {
  runDatabasePreflight,
  executeDatabasePreflightProbe,
  sanitizePreflightErrorMessage,
  promptMaskedPassword,
  loadSslCa,
  EvidenceLedgerDatabasePreflightError,
  DEFAULT_DATABASE,
  DEFAULT_USER,
  TARGET_DATA_DIR,
  type InteractiveTerminalStream,
  type InteractiveOutputStream,
  type DatabaseConnectionDetails,
} from '../scripts/evidence-ledger-preflight-database.mjs';

// Real self-signed CA and Server certificate pair generated with valid 10-year validity window
const TEST_CA_PEM = `-----BEGIN CERTIFICATE-----
MIIC/zCCAeegAwIBAgIJANOIf6aybdrMMA0GCSqGSIb3DQEBCwUAMDMxMTAvBgNVBAMTKEhlcm1l
cyBFdmlkZW5jZSBEaXNwb3NhYmxlIExvY2FsIFJvb3QgQ0EwHhcNMjYxMTE0MTAwMzIyWhcNMzYx
MTE0MTAwMzIyWjAzMTEwLwYDVQQDEyhIZXJtZXMgRXZpZGVuY2UgRGlzcG9zYWJsZSBMb2NhbCBS
b290IENBMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEArb5bgush1EnNI0cAHVHWaoyf
9/hHKlsYxAySnAR3i8OeH+2ZmIo4+GaOSlyA0ws434MPfzfVSrwD4lYLgGg0cK5VJ0HGutF+IYU7
4vgos8+4jWgsa+9rAVHZ8yz8Rm3QVoRIrU/bg5TeApbd4MlA6thqQMdXxSF17L3Ey9F8pb6R436B
EIdJa+23HbObD6ROFvrLs2FAt5Qc8GDxzrNvrQvBGM7VOIG8I/mpVbNC+gd1Vimg+VDyob4SSOJl
NdtwZXE2jBCUaLVCa8vOIdMMweB0j1Wv84EuBMffZiOE4jH6MCj/kH/VE6COh/EM1e/Sp8LYRYmO
gRETPwldYCYeiQIDAQABoxYwFDASBgNVHRMBAf8ECDAGAQH/AgEAMA0GCSqGSIb3DQEBCwUAA4IB
AQAD0PTC00ngRKShF+kz80U5zlWJVhdepLBKqexi78wUsn8Lu2OJwxglJoWP1IFC3V5ycjfpuMOD
5fSg0RuyoZzU/cX3roV/rqXg2ZoJwiq2AQpZWwOp8CZ4SGqT3pIyDQhJTCFzS68+76X/l3ctVJv4
IpO3yG6wY0UxJT7K7IyauwrRKIiZQ6hNQWw2o4KAinvwATo0x48n8TzAIkoYqXD/97RlSnqfh/Rs
mZLy4FTHp0dg/B8FT8pylDY5WX7aF0TSddgbfjBX/NjSuu8f4tuQ0ZOSjuKaUQvreykK5pT2YPAq
dKev44r23G8nz0dj08dvSogJntzJHu0d2C0D2Tiw
-----END CERTIFICATE-----`;

const TEST_SERVER_PEM = `-----BEGIN CERTIFICATE-----
MIICyDCCAbCgAwIBAgIJAOM71UofFOnsMA0GCSqGSIb3DQEBCwUAMDMxMTAvBgNVBAMTKEhlcm1l
cyBFdmlkZW5jZSBEaXNwb3NhYmxlIExvY2FsIFJvb3QgQ0EwHhcNMjYxMTE0MTAwMzIyWhcNMzEx
MTE0MTAwMzIyWjAUMRIwEAYDVQQDEwkxMjcuMC4wLjEwggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAw
ggEKAoIBAQDBHZ3nAo/XM6+oBByj8PaFG5Vww+xbDexPhaeY+jkk9xyv6P204OWwTrlD05bqmTli
IO3ZBcbn5sk2n2l9Rm3fB2oXCKk0YyfJQxemy78RXYQUzaWgj3NtEj2ltzIH91J0wvBSNqrja9zd
6Nnk0c5ifPmJIZVBHnUy5GCYVJJLKF8N7zuerihNG/E+JoQUNlUasOhXSWrJ1Hm6A3nWoXseEbh+
1pily2Q7fwmWEnpN+cPu3/DTNoD2X4d/EMpEwiWMIWL0X1GTm+6TGgXc0RZm2tlmO+nrnZNibQDN
PiL9yrvLJjQoCjXq1B5OgF47UKFtnJPTKY5q6nCKROA44Zw9AgMBAAEwDQYJKoZIhvcNAQELBQAD
ggEBAES8i+NvPgI+6FC7MqWIDRifvsJN5riTFywM/pDoIqstx9tykcMAktbjm2ZCouy+0hj6ooNQ
CfU/8/pcfRhYB4Lv5fP7FwZOApfUSl7KWuHD6yGWr2sjlrmkz63t4v4AGyB2v9iiVdSMTtOAVE6T
GbGPKTtkIFtBhMFIKo5Q9FkHIGOW59PKBTGKDm86uPIQ96UKuasSfwTMjKpYcOW94dAi5oKdwmGE
AgRdEfWdAYFCfNblMja4/xgpWsKcJmCBAwP6zFbvOsXkFEwg2kT/wh9tnl9jzIgtXcr3ssOWYtu/
Q4l0KRYZLKcFE9abLOnBzmTxvi6Pqyre9a0RasSxdww=
-----END CERTIFICATE-----`;

function createMockFs(files: Record<string, string | Buffer> = {}) {
  const normalizedFiles: Record<string, string | Buffer> = {};
  for (const [key, val] of Object.entries(files)) {
    normalizedFiles[key.replace(/\\/g, '/').toLowerCase()] = val;
  }

  return {
    existsSync(p: string) {
      const norm = p.replace(/\\/g, '/').toLowerCase();
      return norm in normalizedFiles;
    },
    readFileSync(p: string) {
      const norm = p.replace(/\\/g, '/').toLowerCase();
      if (!(norm in normalizedFiles)) {
        throw new Error(`ENOENT: no such file or directory, open '${p}'`);
      }
      return normalizedFiles[norm];
    },
  };
}

class MockTtyInputStream extends EventEmitter implements InteractiveTerminalStream {
  isTTY = true;
  isRaw = false;
  rawMode = false;
  failSetRawMode = false;
  changeStateThenThrowOnSetRawMode = false;
  failRestore = false;
  failRemoveListenerType: string | null = null;
  removeListenerCalls: string[] = [];

  setRawMode(mode: boolean) {
    if (this.changeStateThenThrowOnSetRawMode && mode === true) {
      this.rawMode = true;
      this.isRaw = true;
      throw new Error('EPERM: state changed then threw');
    }
    if (this.failSetRawMode) {
      throw new Error('EPERM: setRawMode failed');
    }
    if (this.failRestore && mode === false) {
      throw new Error('EPERM: setRawMode restore failed');
    }
    this.rawMode = mode;
    this.isRaw = mode;
    return this;
  }

  override removeListener(event: string | symbol, listener: Parameters<EventEmitter['removeListener']>[1]) {
    this.removeListenerCalls.push(String(event));
    if (this.failRemoveListenerType === String(event)) {
      throw new Error(`EBADF: failed to remove ${String(event)} listener`);
    }
    return super.removeListener(event, listener);
  }

  resume() {
    return this;
  }
}

class MockOutputStream implements InteractiveOutputStream {
  written = '';
  failWrite = false;
  failOnFirstMasked = false;
  failOnLaterMasked = false;
  failOnBackspace = false;
  failOnNewline = false;
  returnBackpressure = false;
  maskedCount = 0;

  write(chunk: string | Uint8Array) {
    const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString();

    if (this.failWrite) {
      throw new Error('EIO: write error');
    }
    if (text === '*' && this.failOnFirstMasked && this.maskedCount === 0) {
      throw new Error('EIO: first masked character write failed');
    }
    if (text === '*' && this.failOnLaterMasked && this.maskedCount >= 1) {
      throw new Error('EIO: later masked character write failed');
    }
    if (text === '\b \b' && this.failOnBackspace) {
      throw new Error('EIO: backspace write failed');
    }
    if (text === '\n' && this.failOnNewline) {
      throw new Error('EIO: newline write failed');
    }

    if (text === '*') {
      this.maskedCount++;
    }

    this.written += text;

    if (this.returnBackpressure) {
      return false;
    }
    return true;
  }
}

describe('Hermes Evidence Ledger Offline Infrastructure Preflight Tooling', () => {
  describe('Git Repository and Working Tree Preflight', () => {
    it('1. accepts clean working tree on main branch with exact HEAD in operational mode', () => {
      const gitCmd = (subcommand: string, args: string[] = []) => {
        if (subcommand === 'rev-parse' && args[0] === '--show-toplevel') return 'C:/Projects/Buholex-rev/WebBuholex';
        if (subcommand === 'branch') return 'main';
        if (subcommand === 'rev-parse' && args[0] === 'HEAD') return EXPECTED_HEAD;
        if (subcommand === 'status') return '';
        return '';
      };

      const result = validateRepoState({
        repoPath: 'C:/Projects/Buholex-rev/WebBuholex',
        expectedRepoRoot: 'C:/Projects/Buholex-rev/WebBuholex',
        mode: 'operational',
        gitCommand: gitCmd,
      });

      expect(result.branch).toBe('main');
      expect(result.head).toBe(EXPECTED_HEAD);
      expect(result.mode).toBe('operational');
    });

    it('2. rejects wrong repository path', () => {
      const gitCmd = () => 'C:/Other/Repo';
      expect(() =>
        validateRepoState({
          repoPath: 'C:/Projects/Buholex-rev/WebBuholex',
          expectedRepoRoot: 'C:/Projects/Buholex-rev/WebBuholex',
          gitCommand: gitCmd,
        })
      ).toThrow('repository_path_mismatch');
    });

    it('2b. rejects wrong repository root even when branch and HEAD match', () => {
      const gitCmd = (subcommand: string, args: string[] = []) => {
        if (subcommand === 'rev-parse' && args[0] === '--show-toplevel') return 'C:/Other/Location/WebBuholex';
        if (subcommand === 'branch') return 'main';
        if (subcommand === 'rev-parse' && args[0] === 'HEAD') return EXPECTED_HEAD;
        if (subcommand === 'status') return '';
        return '';
      };

      expect(() =>
        validateRepoState({
          expectedRepoRoot: EXPECTED_REPO_ROOT,
          gitCommand: gitCmd,
        })
      ).toThrow('repository_path_mismatch');
    });

    it('3. rejects non-main branch', () => {
      const gitCmd = (subcommand: string) => {
        if (subcommand === 'rev-parse') return EXPECTED_REPO_ROOT;
        if (subcommand === 'branch') return 'feature/experimental';
        return '';
      };

      expect(() =>
        validateRepoState({
          expectedRepoRoot: EXPECTED_REPO_ROOT,
          gitCommand: gitCmd,
        })
      ).toThrow('git_branch_mismatch');
    });

    it('4. rejects unexpected Git commit HEAD', () => {
      const gitCmd = (subcommand: string, args: string[] = []) => {
        if (subcommand === 'rev-parse' && args[0] === '--show-toplevel') return EXPECTED_REPO_ROOT;
        if (subcommand === 'branch') return 'main';
        if (subcommand === 'rev-parse' && args[0] === 'HEAD') return '0000000000000000000000000000000000000000';
        if (subcommand === 'merge-base') throw new Error('not an ancestor');
        return '';
      };

      expect(() =>
        validateRepoState({
          expectedRepoRoot: EXPECTED_REPO_ROOT,
          gitCommand: gitCmd,
        })
      ).toThrow('git_head_mismatch');
    });

    it('5. rejects dirty working tree with untracked or modified files in operational mode', () => {
      const gitCmd = (subcommand: string, args: string[] = []) => {
        if (subcommand === 'rev-parse' && args[0] === '--show-toplevel') return EXPECTED_REPO_ROOT;
        if (subcommand === 'branch') return 'main';
        if (subcommand === 'rev-parse' && args[0] === 'HEAD') return EXPECTED_HEAD;
        if (subcommand === 'status') return ' M src/index.ts\n?? untracked.txt';
        return '';
      };

      expect(() =>
        validateRepoState({
          expectedRepoRoot: EXPECTED_REPO_ROOT,
          mode: 'operational',
          gitCommand: gitCmd,
        })
      ).toThrow('git_working_tree_dirty');
    });

    it('5b. permits controlled development baseline with exactly five untracked preflight files', () => {
      const gitCmd = (subcommand: string, args: string[] = []) => {
        if (subcommand === 'rev-parse' && args[0] === '--show-toplevel') return EXPECTED_REPO_ROOT;
        if (subcommand === 'branch') return 'main';
        if (subcommand === 'rev-parse' && args[0] === 'HEAD') return EXPECTED_HEAD;
        if (subcommand === 'status') {
          return [
            '?? scripts/evidence-ledger-preflight-offline.mjs',
            '?? scripts/evidence-ledger-preflight-offline.d.mts',
            '?? scripts/evidence-ledger-preflight-database.mjs',
            '?? scripts/evidence-ledger-preflight-database.d.mts',
            '?? tests/evidence-ledger-preflight.test.ts',
          ].join('\n');
        }
        return '';
      };

      const res = validateRepoState({
        expectedRepoRoot: EXPECTED_REPO_ROOT,
        mode: 'development',
        gitCommand: gitCmd,
      });

      expect(res.mode).toBe('development');
    });

    it('5c. rejects development baseline if tracked modifications exist', () => {
      const gitCmd = (subcommand: string, args: string[] = []) => {
        if (subcommand === 'rev-parse' && args[0] === '--show-toplevel') return EXPECTED_REPO_ROOT;
        if (subcommand === 'branch') return 'main';
        if (subcommand === 'rev-parse' && args[0] === 'HEAD') return EXPECTED_HEAD;
        if (subcommand === 'status') {
          return ' M scripts/evidence-ledger-migrate.mjs\n?? tests/evidence-ledger-preflight.test.ts';
        }
        return '';
      };

      expect(() =>
        validateRepoState({
          expectedRepoRoot: EXPECTED_REPO_ROOT,
          mode: 'development',
          gitCommand: gitCmd,
        })
      ).toThrow('git_working_tree_dirty');
    });

    it('5d. rejects development baseline if unexpected untracked file is present', () => {
      const gitCmd = (subcommand: string, args: string[] = []) => {
        if (subcommand === 'rev-parse' && args[0] === '--show-toplevel') return EXPECTED_REPO_ROOT;
        if (subcommand === 'branch') return 'main';
        if (subcommand === 'rev-parse' && args[0] === 'HEAD') return EXPECTED_HEAD;
        if (subcommand === 'status') {
          return '?? tests/evidence-ledger-preflight.test.ts\n?? unexpected_scratch.txt';
        }
        return '';
      };

      expect(() =>
        validateRepoState({
          expectedRepoRoot: EXPECTED_REPO_ROOT,
          mode: 'development',
          gitCommand: gitCmd,
        })
      ).toThrow('unexpected untracked file present in development baseline');
    });

    it('5e. accepts operational baseline after a new commit that descends from AUDITED_BASE_HEAD and modifies only permitted files with clean working tree', () => {
      const operationalCommit = '1111111111111111111111111111111111111111';
      const gitCmd = (subcommand: string, args: string[] = []) => {
        if (subcommand === 'rev-parse' && args[0] === '--show-toplevel') return EXPECTED_REPO_ROOT;
        if (subcommand === 'branch') return 'main';
        if (subcommand === 'rev-parse' && args[0] === 'HEAD') return operationalCommit;
        if (subcommand === 'merge-base' && args[0] === '--is-ancestor') return '';
        if (subcommand === 'diff' && args[0] === '--name-only') {
          return [
            'scripts/evidence-ledger-preflight-offline.mjs',
            'scripts/evidence-ledger-preflight-offline.d.mts',
            'scripts/evidence-ledger-preflight-database.mjs',
            'scripts/evidence-ledger-preflight-database.d.mts',
            'tests/evidence-ledger-preflight.test.ts',
          ].join('\n');
        }
        if (subcommand === 'status') return '';
        return '';
      };

      const res = evaluateRepoStateForTest({
        expectedRepoRoot: EXPECTED_REPO_ROOT,
        mode: 'operational',
        gitCommand: gitCmd,
      });

      expect(res.mode).toBe('operational');
      expect(res.head).toBe(operationalCommit);
      expect(res.repositoryIntegrityVerified).toBe(true);
      expect(res.isAuditedBase).toBe(false);
      expect(res.descendantFromAuditedBase).toBe(true);
    });

    it('5f. rejects operational commit when HEAD is not a descendant of AUDITED_BASE_HEAD', () => {
      const operationalCommit = '2222222222222222222222222222222222222222';
      const gitCmd = (subcommand: string, args: string[] = []) => {
        if (subcommand === 'rev-parse' && args[0] === '--show-toplevel') return EXPECTED_REPO_ROOT;
        if (subcommand === 'branch') return 'main';
        if (subcommand === 'rev-parse' && args[0] === 'HEAD') return operationalCommit;
        if (subcommand === 'merge-base' && args[0] === '--is-ancestor') {
          throw new Error('not an ancestor');
        }
        return '';
      };

      expect(() =>
        evaluateRepoStateForTest({
          expectedRepoRoot: EXPECTED_REPO_ROOT,
          mode: 'operational',
          gitCommand: gitCmd,
        })
      ).toThrow('commit_lineage_unverified');
    });

    it('5g. rejects operational commit when diff touches unauthorized protected files outside preflight tooling', () => {
      const operationalCommit = '3333333333333333333333333333333333333333';
      const gitCmd = (subcommand: string, args: string[] = []) => {
        if (subcommand === 'rev-parse' && args[0] === '--show-toplevel') return EXPECTED_REPO_ROOT;
        if (subcommand === 'branch') return 'main';
        if (subcommand === 'rev-parse' && args[0] === 'HEAD') return operationalCommit;
        if (subcommand === 'merge-base' && args[0] === '--is-ancestor') return '';
        if (subcommand === 'diff' && args[0] === '--name-only') {
          return 'scripts/evidence-ledger-migrate.mjs';
        }
        return '';
      };

      expect(() =>
        evaluateRepoStateForTest({
          expectedRepoRoot: EXPECTED_REPO_ROOT,
          mode: 'operational',
          gitCommand: gitCmd,
        })
      ).toThrow('unauthorized_commit_diff');
    });

    it('5h. rejects operational commit when working tree is dirty', () => {
      const operationalCommit = '4444444444444444444444444444444444444444';
      const gitCmd = (subcommand: string, args: string[] = []) => {
        if (subcommand === 'rev-parse' && args[0] === '--show-toplevel') return EXPECTED_REPO_ROOT;
        if (subcommand === 'branch') return 'main';
        if (subcommand === 'rev-parse' && args[0] === 'HEAD') return operationalCommit;
        if (subcommand === 'merge-base' && args[0] === '--is-ancestor') return '';
        if (subcommand === 'diff' && args[0] === '--name-only') {
          return 'scripts/evidence-ledger-preflight-offline.mjs';
        }
        if (subcommand === 'status') return ' M scripts/evidence-ledger-preflight-offline.mjs';
        return '';
      };

      expect(() =>
        evaluateRepoStateForTest({
          expectedRepoRoot: EXPECTED_REPO_ROOT,
          mode: 'operational',
          gitCommand: gitCmd,
        })
      ).toThrow('git_working_tree_dirty');
    });

    it('5i. caller-supplied approved HEAD cannot grant trust or bypass checks', () => {
      const unrelatedCommit = '9999999999999999999999999999999999999999';
      const gitCmd = (subcommand: string, args: string[] = []) => {
        if (subcommand === 'rev-parse' && args[0] === '--show-toplevel') return EXPECTED_REPO_ROOT;
        if (subcommand === 'branch') return 'main';
        if (subcommand === 'rev-parse' && args[0] === 'HEAD') return unrelatedCommit;
        if (subcommand === 'merge-base') throw new Error('not an ancestor');
        return '';
      };

      expect(() =>
        evaluateRepoStateForTest({
          expectedRepoRoot: EXPECTED_REPO_ROOT,
          mode: 'operational',
          gitCommand: gitCmd,
        })
      ).toThrow('commit_lineage_unverified');
    });

    it('5j. unapproved descendant does not imply human authorization', () => {
      const descendantCommit = '5555555555555555555555555555555555555555';
      const gitCmd = (subcommand: string, args: string[] = []) => {
        if (subcommand === 'rev-parse' && args[0] === '--show-toplevel') return EXPECTED_REPO_ROOT;
        if (subcommand === 'branch') return 'main';
        if (subcommand === 'rev-parse' && args[0] === 'HEAD') return descendantCommit;
        if (subcommand === 'merge-base' && args[0] === '--is-ancestor') return '';
        if (subcommand === 'diff' && args[0] === '--name-only') {
          return 'scripts/evidence-ledger-preflight-offline.mjs';
        }
        if (subcommand === 'status') return '';
        return '';
      };

      const res = evaluateRepoStateForTest({
        expectedRepoRoot: EXPECTED_REPO_ROOT,
        mode: 'operational',
        gitCommand: gitCmd,
      });

      expect(res.repositoryIntegrityVerified).toBe(true);
      expect(res.isAuditedBase).toBe(false);
      expect(res.descendantFromAuditedBase).toBe(true);
      expect('isApprovedHead' in res).toBe(false);
      expect('humanApproved' in res).toBe(false);
    });

    it('5k. rejects operational baseline when git index has staged changes', () => {
      const gitCmd = (subcommand: string, args: string[] = []) => {
        if (subcommand === 'rev-parse' && args[0] === '--show-toplevel') return EXPECTED_REPO_ROOT;
        if (subcommand === 'branch') return 'main';
        if (subcommand === 'rev-parse' && args[0] === 'HEAD') return AUDITED_BASE_HEAD;
        if (subcommand === 'status') return 'M  scripts/evidence-ledger-preflight-offline.mjs';
        return '';
      };

      expect(() =>
        evaluateRepoStateForTest({
          expectedRepoRoot: EXPECTED_REPO_ROOT,
          mode: 'operational',
          gitCommand: gitCmd,
        })
      ).toThrow('git_working_tree_dirty');
    });

    it('5l. rejects operational baseline when untracked files are present', () => {
      const gitCmd = (subcommand: string, args: string[] = []) => {
        if (subcommand === 'rev-parse' && args[0] === '--show-toplevel') return EXPECTED_REPO_ROOT;
        if (subcommand === 'branch') return 'main';
        if (subcommand === 'rev-parse' && args[0] === 'HEAD') return AUDITED_BASE_HEAD;
        if (subcommand === 'status') return '?? unexpected_untracked.txt';
        return '';
      };

      expect(() =>
        evaluateRepoStateForTest({
          expectedRepoRoot: EXPECTED_REPO_ROOT,
          mode: 'operational',
          gitCommand: gitCmd,
        })
      ).toThrow('git_working_tree_dirty');
    });

    it('5m. rejects operational commit when git merge-base fails (unrelated history)', () => {
      const unrelatedCommit = '6666666666666666666666666666666666666666';
      const gitCmd = (subcommand: string, args: string[] = []) => {
        if (subcommand === 'rev-parse' && args[0] === '--show-toplevel') return EXPECTED_REPO_ROOT;
        if (subcommand === 'branch') return 'main';
        if (subcommand === 'rev-parse' && args[0] === 'HEAD') return unrelatedCommit;
        if (subcommand === 'merge-base') throw new Error('fatal: Not a valid object name');
        return '';
      };

      expect(() =>
        evaluateRepoStateForTest({
          expectedRepoRoot: EXPECTED_REPO_ROOT,
          mode: 'operational',
          gitCommand: gitCmd,
        })
      ).toThrow('commit_lineage_unverified');
    });

    it('5n. validateOperationalRepoState is a parameter-free fixed production validator', () => {
      expect(typeof validateOperationalRepoState).toBe('function');
      expect(validateOperationalRepoState.length).toBe(0);
    });
  });

  describe('Windows Identity and Elevation Preflight', () => {
    it('6. accepts expected user in non-elevated shell', () => {
      const mockOs = { userInfo: () => ({ username: 'USER' }) };
      const mockExec = () => 'False';

      const res = validateWindowsIdentity({
        expectedUser: 'USER',
        osModule: mockOs,
        execCommand: mockExec,
      });

      expect(res.currentUser).toBe('USER');
      expect(res.isElevated).toBe(false);
    });

    it('7. rejects Administrator elevated execution', () => {
      const mockOs = { userInfo: () => ({ username: 'USER' }) };
      const mockExec = () => 'True';

      expect(() =>
        validateWindowsIdentity({
          expectedUser: 'USER',
          osModule: mockOs,
          execCommand: mockExec,
        })
      ).toThrow('elevated_privileges_prohibited');
    });

    it('8. rejects mismatched user identity', () => {
      const mockOs = { userInfo: () => ({ username: 'DifferentUser' }) };
      expect(() =>
        validateWindowsIdentity({
          expectedUser: 'USER',
          osModule: mockOs,
        })
      ).toThrow('user_identity_mismatch');
    });

    it('8b. fails closed when elevation query fails', () => {
      const mockOs = { userInfo: () => ({ username: 'USER' }) };
      const mockExec = () => {
        throw new Error('PowerShell execution failed');
      };

      expect(() =>
        validateWindowsIdentity({
          expectedUser: 'USER',
          osModule: mockOs,
          execCommand: mockExec,
        })
      ).toThrow('windows_elevation_check_failed');
    });

    it('8c. fails closed when elevation response is malformed', () => {
      const mockOs = { userInfo: () => ({ username: 'USER' }) };
      const mockExec = () => 'Maybe';

      expect(() =>
        validateWindowsIdentity({
          expectedUser: 'USER',
          osModule: mockOs,
          execCommand: mockExec,
        })
      ).toThrow('windows_elevation_check_malformed');
    });

    it('8d. rejects missing expected Windows identity', () => {
      expect(() =>
        validateWindowsIdentity({
          expectedUser: '',
        })
      ).toThrow('missing_expected_user_identity');
    });
  });

  describe('PostgreSQL Postmaster Process & Data Directory Preflight', () => {
    const validDataDir = DEFAULT_DATA_DIR;
    const validPidContent = `10736\n${validDataDir}\n1731550000\n5433\n/tmp\n127.0.0.1\n`;

    it('9. accepts active PostgreSQL 17 process targeting disposable data directory', () => {
      const mockFs = createMockFs({
        [`${validDataDir}/PG_VERSION`]: '17\n',
        [`${validDataDir}/postmaster.pid`]: validPidContent,
      });

      const mockExec = () =>
        JSON.stringify({
          ProcessId: 10736,
          ExecutablePath: EXPECTED_POSTGRES_EXE,
          CommandLine: `"${EXPECTED_POSTGRES_EXE}" -D "${validDataDir}"`,
          Owner: 'USER',
        });

      const res = validatePostmasterProcess({
        dataDir: validDataDir,
        expectedUser: 'USER',
        fsModule: mockFs,
        execCommand: mockExec,
      });

      expect(res.postmasterPid).toBe(10736);
      expect(res.port).toBe(5433);
    });

    it('9b. accepts active PostgreSQL 17 process with real quoted "-D" and quoted data directory syntax', () => {
      const mockFs = createMockFs({
        [`${validDataDir}/PG_VERSION`]: '17\n',
        [`${validDataDir}/postmaster.pid`]: validPidContent,
      });

      const mockExec = () =>
        JSON.stringify({
          ProcessId: 10736,
          ExecutablePath: EXPECTED_POSTGRES_EXE,
          CommandLine: `"${EXPECTED_POSTGRES_EXE}" "-D" "${validDataDir}"`,
          Owner: 'USER',
        });

      const res = validatePostmasterProcess({
        dataDir: validDataDir,
        expectedUser: 'USER',
        fsModule: mockFs,
        execCommand: mockExec,
      });

      expect(res.postmasterPid).toBe(10736);
      expect(res.port).toBe(5433);
    });

    it('9c. accepts active PostgreSQL 17 process with unquoted -D and unquoted data directory syntax', () => {
      const mockFs = createMockFs({
        [`${validDataDir}/PG_VERSION`]: '17\n',
        [`${validDataDir}/postmaster.pid`]: validPidContent,
      });

      const mockExec = () =>
        JSON.stringify({
          ProcessId: 10736,
          ExecutablePath: EXPECTED_POSTGRES_EXE,
          CommandLine: `${EXPECTED_POSTGRES_EXE} -D ${validDataDir.replace(/\//g, '\\')}`,
          Owner: 'USER',
        });

      const res = validatePostmasterProcess({
        dataDir: validDataDir,
        expectedUser: 'USER',
        fsModule: mockFs,
        execCommand: mockExec,
      });

      expect(res.postmasterPid).toBe(10736);
      expect(res.port).toBe(5433);
    });

    it('10. rejects wrong PG_VERSION', () => {
      const mockFs = createMockFs({
        [`${validDataDir}/PG_VERSION`]: '16\n',
      });

      expect(() =>
        validatePostmasterProcess({
          dataDir: validDataDir,
          fsModule: mockFs,
        })
      ).toThrow('pg_version_mismatch');
    });

    it('11. rejects invalid postmaster PID', () => {
      const mockFs = createMockFs({
        [`${validDataDir}/PG_VERSION`]: '17\n',
        [`${validDataDir}/postmaster.pid`]: `not_a_pid\n${validDataDir}\n1731550000\n5433\n/tmp\n127.0.0.1\n`,
      });

      expect(() =>
        validatePostmasterProcess({
          dataDir: validDataDir,
          fsModule: mockFs,
        })
      ).toThrow('invalid_postmaster_pid');
    });

    it('11b. rejects negative or non-positive PID', () => {
      const mockFs = createMockFs({
        [`${validDataDir}/PG_VERSION`]: '17\n',
        [`${validDataDir}/postmaster.pid`]: `-10736\n${validDataDir}\n1731550000\n5433\n/tmp\n127.0.0.1\n`,
      });

      expect(() =>
        validatePostmasterProcess({
          dataDir: validDataDir,
          fsModule: mockFs,
        })
      ).toThrow('invalid_postmaster_pid');
    });

    it('11c. rejects wildcard listen address in postmaster.pid', () => {
      const mockFs = createMockFs({
        [`${validDataDir}/PG_VERSION`]: '17\n',
        [`${validDataDir}/postmaster.pid`]: `10736\n${validDataDir}\n1731550000\n5433\n/tmp\n*\n`,
      });

      expect(() =>
        validatePostmasterProcess({
          dataDir: validDataDir,
          fsModule: mockFs,
        })
      ).toThrow('postmaster_pid_listen_address_invalid');
    });

    it('11d. rejects empty listen address in postmaster.pid', () => {
      const mockFs = createMockFs({
        [`${validDataDir}/PG_VERSION`]: '17\n',
        [`${validDataDir}/postmaster.pid`]: `10736\n${validDataDir}\n1731550000\n5433\n/tmp\n\n`,
      });

      expect(() =>
        validatePostmasterProcess({
          dataDir: validDataDir,
          fsModule: mockFs,
        })
      ).toThrow('postmaster_pid_listen_address_invalid');
    });

    it('11e. rejects additional listen addresses in postmaster.pid', () => {
      const mockFs = createMockFs({
        [`${validDataDir}/PG_VERSION`]: '17\n',
        [`${validDataDir}/postmaster.pid`]: `10736\n${validDataDir}\n1731550000\n5433\n/tmp\n127.0.0.1, ::1\n`,
      });

      expect(() =>
        validatePostmasterProcess({
          dataDir: validDataDir,
          fsModule: mockFs,
        })
      ).toThrow('postmaster_pid_listen_address_invalid');
    });

    it('12. rejects wrong postmaster executable path', () => {
      const mockFs = createMockFs({
        [`${validDataDir}/PG_VERSION`]: '17\n',
        [`${validDataDir}/postmaster.pid`]: validPidContent,
      });

      const mockExec = () =>
        JSON.stringify({
          ProcessId: 10736,
          ExecutablePath: 'C:\\Fake\\PostgreSQL\\17\\bin\\postgres.exe',
          CommandLine: `"C:\\Fake\\PostgreSQL\\17\\bin\\postgres.exe" -D "${validDataDir}"`,
          Owner: 'USER',
        });

      expect(() =>
        validatePostmasterProcess({
          dataDir: validDataDir,
          fsModule: mockFs,
          execCommand: mockExec,
        })
      ).toThrow('invalid_postmaster_executable');
    });

    it('13. rejects wrong postmaster command line data directory', () => {
      const mockFs = createMockFs({
        [`${validDataDir}/PG_VERSION`]: '17\n',
        [`${validDataDir}/postmaster.pid`]: validPidContent,
      });

      const mockExec = () =>
        JSON.stringify({
          ProcessId: 10736,
          ExecutablePath: EXPECTED_POSTGRES_EXE,
          CommandLine: `"${EXPECTED_POSTGRES_EXE}" -D "C:\\Other\\Directory"`,
          Owner: 'USER',
        });

      expect(() =>
        validatePostmasterProcess({
          dataDir: validDataDir,
          fsModule: mockFs,
          execCommand: mockExec,
        })
      ).toThrow('invalid_postmaster_commandline');
    });

    it('13b. rejects data directory with matching substring but non-equal path', () => {
      const substringDir = `${validDataDir}_fake`;
      expect(() =>
        validatePostmasterProcess({
          dataDir: substringDir,
        })
      ).toThrow('data_directory_mismatch');
    });

    it('13c. rejects malformed CIM process JSON', () => {
      const mockFs = createMockFs({
        [`${validDataDir}/PG_VERSION`]: '17\n',
        [`${validDataDir}/postmaster.pid`]: validPidContent,
      });

      const mockExec = () => '{ malformed json';

      expect(() =>
        validatePostmasterProcess({
          dataDir: validDataDir,
          fsModule: mockFs,
          execCommand: mockExec,
        })
      ).toThrow('failed_to_parse_process_info_json');
    });

    it('13d. rejects missing process owner in CIM response', () => {
      const mockFs = createMockFs({
        [`${validDataDir}/PG_VERSION`]: '17\n',
        [`${validDataDir}/postmaster.pid`]: validPidContent,
      });

      const mockExec = () =>
        JSON.stringify({
          ProcessId: 10736,
          ExecutablePath: EXPECTED_POSTGRES_EXE,
          CommandLine: `"${EXPECTED_POSTGRES_EXE}" -D "${validDataDir}"`,
          Owner: '',
        });

      expect(() =>
        validatePostmasterProcess({
          dataDir: validDataDir,
          expectedUser: 'USER',
          fsModule: mockFs,
          execCommand: mockExec,
        })
      ).toThrow('missing_process_owner');
    });

    it('13e. rejects postmaster command line with missing path after -D', () => {
      const mockFs = createMockFs({
        [`${validDataDir}/PG_VERSION`]: '17\n',
        [`${validDataDir}/postmaster.pid`]: validPidContent,
      });

      const mockExec = () =>
        JSON.stringify({
          ProcessId: 10736,
          ExecutablePath: EXPECTED_POSTGRES_EXE,
          CommandLine: `"${EXPECTED_POSTGRES_EXE}" "-D"`,
          Owner: 'USER',
        });

      expect(() =>
        validatePostmasterProcess({
          dataDir: validDataDir,
          fsModule: mockFs,
          execCommand: mockExec,
        })
      ).toThrow('invalid_postmaster_commandline');
    });

    it('13f. rejects postmaster command line with duplicate -D flags', () => {
      const mockFs = createMockFs({
        [`${validDataDir}/PG_VERSION`]: '17\n',
        [`${validDataDir}/postmaster.pid`]: validPidContent,
      });

      const mockExec = () =>
        JSON.stringify({
          ProcessId: 10736,
          ExecutablePath: EXPECTED_POSTGRES_EXE,
          CommandLine: `"${EXPECTED_POSTGRES_EXE}" "-D" "${validDataDir}" "-D" "C:/other"`,
          Owner: 'USER',
        });

      expect(() =>
        validatePostmasterProcess({
          dataDir: validDataDir,
          fsModule: mockFs,
          execCommand: mockExec,
        })
      ).toThrow('invalid_postmaster_commandline');
    });

    it('13g. rejects postmaster command line with relative data directory path', () => {
      const mockFs = createMockFs({
        [`${validDataDir}/PG_VERSION`]: '17\n',
        [`${validDataDir}/postmaster.pid`]: validPidContent,
      });

      const mockExec = () =>
        JSON.stringify({
          ProcessId: 10736,
          ExecutablePath: EXPECTED_POSTGRES_EXE,
          CommandLine: `"${EXPECTED_POSTGRES_EXE}" "-D" "./data"`,
          Owner: 'USER',
        });

      expect(() =>
        validatePostmasterProcess({
          dataDir: validDataDir,
          fsModule: mockFs,
          execCommand: mockExec,
        })
      ).toThrow('invalid_postmaster_commandline');
    });

    it('13h. rejects postmaster command line with wrong data directory in quoted "-D" syntax', () => {
      const mockFs = createMockFs({
        [`${validDataDir}/PG_VERSION`]: '17\n',
        [`${validDataDir}/postmaster.pid`]: validPidContent,
      });

      const mockExec = () =>
        JSON.stringify({
          ProcessId: 10736,
          ExecutablePath: EXPECTED_POSTGRES_EXE,
          CommandLine: `"${EXPECTED_POSTGRES_EXE}" "-D" "C:/wrong_path"`,
          Owner: 'USER',
        });

      expect(() =>
        validatePostmasterProcess({
          dataDir: validDataDir,
          fsModule: mockFs,
          execCommand: mockExec,
        })
      ).toThrow('invalid_postmaster_commandline');
    });
  });

  describe('TCP Port Listeners and Service Isolation Preflight', () => {
    it('14. accepts exclusive 127.0.0.1:5433 listener owned by postmaster process', () => {
      const mockExec = (_cmd: string, args: string[] = []) => {
        const full = args.join(' ');
        if (full.includes('LocalPort 5433')) {
          return JSON.stringify({
            LocalAddress: '127.0.0.1',
            LocalPort: 5433,
            OwningProcess: 10736,
          });
        }
        if (full.includes('postgresql-x64-17')) {
          return JSON.stringify({ Status: 4, ServiceName: 'postgresql-x64-17' });
        }
        if (full.includes('LocalPort 5432')) {
          return JSON.stringify({ OwningProcess: 6844 });
        }
        return '';
      };

      const res = validatePortListeners({
        postmasterPid: 10736,
        execCommand: mockExec,
      });

      expect(res.port5433Verified).toBe(true);
      expect(res.protectedServiceVerified).toBe(true);
    });

    it('15. rejects non-loopback listener on port 5433 (e.g. 0.0.0.0)', () => {
      const mockExec = (_cmd: string, args: string[] = []) => {
        if (args.join(' ').includes('LocalPort 5433')) {
          return JSON.stringify({
            LocalAddress: '0.0.0.0',
            LocalPort: 5433,
            OwningProcess: 10736,
          });
        }
        return '';
      };

      expect(() =>
        validatePortListeners({
          postmasterPid: 10736,
          execCommand: mockExec,
        })
      ).toThrow('non_loopback_listener_detected');
    });

    it('16. rejects port 5433 owner mismatch', () => {
      const mockExec = (_cmd: string, args: string[] = []) => {
        if (args.join(' ').includes('LocalPort 5433')) {
          return JSON.stringify({
            LocalAddress: '127.0.0.1',
            LocalPort: 5433,
            OwningProcess: 99999,
          });
        }
        return '';
      };

      expect(() =>
        validatePortListeners({
          postmasterPid: 10736,
          execCommand: mockExec,
        })
      ).toThrow('port_5433_owner_mismatch');
    });

    it('17. rejects when protected service is down', () => {
      const mockExec = (_cmd: string, args: string[] = []) => {
        const full = args.join(' ');
        if (full.includes('LocalPort 5433')) {
          return JSON.stringify({ LocalAddress: '127.0.0.1', LocalPort: 5433, OwningProcess: 10736 });
        }
        if (full.includes('postgresql-x64-17')) {
          return JSON.stringify({ Status: 1, ServiceName: 'postgresql-x64-17' });
        }
        return '';
      };

      expect(() =>
        validatePortListeners({
          postmasterPid: 10736,
          execCommand: mockExec,
        })
      ).toThrow('protected_service_not_running');
    });

    it('18. rejects port 5432 collision with postmaster PID', () => {
      const mockExec = (_cmd: string, args: string[] = []) => {
        const full = args.join(' ');
        if (full.includes('LocalPort 5433')) {
          return JSON.stringify({ LocalAddress: '127.0.0.1', LocalPort: 5433, OwningProcess: 10736 });
        }
        if (full.includes('postgresql-x64-17')) {
          return JSON.stringify({ Status: 4, ServiceName: 'postgresql-x64-17' });
        }
        if (full.includes('LocalPort 5432')) {
          return JSON.stringify({ OwningProcess: 10736 });
        }
        return '';
      };

      expect(() =>
        validatePortListeners({
          postmasterPid: 10736,
          execCommand: mockExec,
        })
      ).toThrow('disposable_postmaster_bound_to_port_5432');
    });

    it('18b. rejects duplicate port 5433 listeners', () => {
      const mockExec = (_cmd: string, args: string[] = []) => {
        if (args.join(' ').includes('LocalPort 5433')) {
          return JSON.stringify([
            { LocalAddress: '127.0.0.1', LocalPort: 5433, OwningProcess: 10736 },
            { LocalAddress: '127.0.0.1', LocalPort: 5433, OwningProcess: 10736 },
          ]);
        }
        return '';
      };

      expect(() =>
        validatePortListeners({
          postmasterPid: 10736,
          execCommand: mockExec,
        })
      ).toThrow('disposable_listener_count_invalid');
    });

    it('18c. rejects when protected service is missing or fails query', () => {
      const mockExec = (_cmd: string, args: string[] = []) => {
        const full = args.join(' ');
        if (full.includes('LocalPort 5433')) {
          return JSON.stringify({ LocalAddress: '127.0.0.1', LocalPort: 5433, OwningProcess: 10736 });
        }
        if (full.includes('postgresql-x64-17')) {
          throw new Error('Service query failed');
        }
        return '';
      };

      expect(() =>
        validatePortListeners({
          postmasterPid: 10736,
          execCommand: mockExec,
        })
      ).toThrow('protected_service_query_failed');
    });

    it('18d. rejects when port 5432 is not listening', () => {
      const mockExec = (_cmd: string, args: string[] = []) => {
        const full = args.join(' ');
        if (full.includes('LocalPort 5433')) {
          return JSON.stringify({ LocalAddress: '127.0.0.1', LocalPort: 5433, OwningProcess: 10736 });
        }
        if (full.includes('postgresql-x64-17')) {
          return JSON.stringify({ Status: 4, ServiceName: 'postgresql-x64-17' });
        }
        if (full.includes('LocalPort 5432')) {
          return '';
        }
        return '';
      };

      expect(() =>
        validatePortListeners({
          postmasterPid: 10736,
          execCommand: mockExec,
        })
      ).toThrow('protected_port_5432_not_listening');
    });
  });

  describe('Configuration and Migration File Hash Verification', () => {
    const validDataDir = 'C:/data';
    const validRepo = 'C:/repo';

    function buildValidFileMap() {
      const map: Record<string, string | Buffer> = {
        'C:/data/postgresql.conf': Buffer.from('mock_conf_content'),
        'C:/data/pg_hba.conf': Buffer.from('mock_hba_content'),
      };
      for (const relPath of Object.keys(EXPECTED_MIGRATION_HASHES)) {
        map[`${validRepo}/${relPath}`] = Buffer.from(`content_of_${relPath}`);
      }
      return map;
    }

    it('19. accepts exact configuration and migration file hashes', () => {
      const files = buildValidFileMap();
      const mockFs = createMockFs(files);

      const mockCrypto = {
        createHash: () => ({
          update: (buf: Buffer) => ({
            digest: () => {
              const str = buf.toString();
              if (str === 'mock_conf_content') return EXPECTED_POSTGRESQL_CONF_HASH;
              if (str === 'mock_hba_content') return EXPECTED_PG_HBA_CONF_HASH;
              for (const [relPath, expHash] of Object.entries(EXPECTED_MIGRATION_HASHES)) {
                if (str === `content_of_${relPath}`) return expHash;
              }
              return 'unexpected_hash';
            },
          }),
        }),
      };

      const res = validateConfigurationHashes({
        dataDir: validDataDir,
        repoRoot: validRepo,
        fsModule: mockFs,
        cryptoModule: mockCrypto,
      });

      expect(res.migrationsVerified).toBe(true);
    });

    it('20. rejects mismatched postgresql.conf hash', () => {
      const files = buildValidFileMap();
      const mockFs = createMockFs(files);
      const mockCrypto = {
        createHash: () => ({
          update: () => ({
            digest: () => 'ALTERED_POSTGRESQL_CONF_HASH',
          }),
        }),
      };

      expect(() =>
        validateConfigurationHashes({
          dataDir: validDataDir,
          repoRoot: validRepo,
          fsModule: mockFs,
          cryptoModule: mockCrypto,
        })
      ).toThrow('postgresql_conf_hash_mismatch');
    });

    it('21. rejects mismatched pg_hba.conf hash', () => {
      const files = buildValidFileMap();
      const mockFs = createMockFs(files);
      const mockCrypto = {
        createHash: () => ({
          update: (buf: Buffer) => ({
            digest: () => {
              if (buf.toString() === 'mock_conf_content') return EXPECTED_POSTGRESQL_CONF_HASH;
              return 'ALTERED_PG_HBA_HASH';
            },
          }),
        }),
      };

      expect(() =>
        validateConfigurationHashes({
          dataDir: validDataDir,
          repoRoot: validRepo,
          fsModule: mockFs,
          cryptoModule: mockCrypto,
        })
      ).toThrow('pg_hba_conf_hash_mismatch');
    });

    it('22. rejects mismatched migration file hash', () => {
      const files = buildValidFileMap();
      const mockFs = createMockFs(files);
      const mockCrypto = {
        createHash: () => ({
          update: (buf: Buffer) => ({
            digest: () => {
              const s = buf.toString();
              if (s === 'mock_conf_content') return EXPECTED_POSTGRESQL_CONF_HASH;
              if (s === 'mock_hba_content') return EXPECTED_PG_HBA_CONF_HASH;
              if (s.includes('0000')) return 'TAMPERED_0000_HASH';
              return 'dummy';
            },
          }),
        }),
      };

      expect(() =>
        validateConfigurationHashes({
          dataDir: validDataDir,
          repoRoot: validRepo,
          fsModule: mockFs,
          cryptoModule: mockCrypto,
        })
      ).toThrow('migration_file_hash_mismatch');
    });
  });

  describe('TLS Certificates Sanity & Cryptographic Preflight', () => {
    const validSslDir = 'C:/ssl';

    it('23. accepts cryptographically valid CA and Server certificates', () => {
      const mockFs = createMockFs({
        [`${validSslDir}/ca.crt`]: TEST_CA_PEM,
        [`${validSslDir}/server.crt`]: TEST_SERVER_PEM,
      });

      const res = validateCertificates({
        sslDir: validSslDir,
        fsModule: mockFs,
        now: new Date('2027-01-01T00:00:00Z'),
      });

      expect(res.cryptographicallyVerified).toBe(true);
    });

    it('24. rejects missing ca.crt or server.crt', () => {
      const mockFs = createMockFs({});
      expect(() =>
        validateCertificates({
          sslDir: validSslDir,
          fsModule: mockFs,
        })
      ).toThrow('missing_ca_certificate');
    });

    it('25. rejects expired certificates', () => {
      const mockFs = createMockFs({
        [`${validSslDir}/ca.crt`]: TEST_CA_PEM,
        [`${validSslDir}/server.crt`]: TEST_SERVER_PEM,
      });

      expect(() =>
        validateCertificates({
          sslDir: validSslDir,
          fsModule: mockFs,
          now: new Date('2040-01-01T00:00:00Z'),
        })
      ).toThrow('ca_certificate_expired');
    });

    it('25b. rejects unexpected CA subject', () => {
      const mockFs = createMockFs({
        [`${validSslDir}/ca.crt`]: TEST_CA_PEM,
        [`${validSslDir}/server.crt`]: TEST_SERVER_PEM,
      });

      expect(() =>
        validateCertificates({
          sslDir: validSslDir,
          expectedCaSubject: 'CN=Untrusted Root CA',
          fsModule: mockFs,
          now: new Date('2027-01-01T00:00:00Z'),
        })
      ).toThrow('ca_subject_mismatch');
    });
  });

  describe('Environment Isolation Preflight', () => {
    it('26. rejects EVIDENCE_LEDGER_PRODUCTION_CONFIRM when present in environment', () => {
      expect(() =>
        validateEnvironmentVariables({
          env: {
            EVIDENCE_LEDGER_PRODUCTION_CONFIRM: 'APPLY_EVIDENCE_LEDGER_PRODUCTION_MIGRATIONS',
          },
        })
      ).toThrow('prohibited_environment_variable_present');
    });

    it('26b. rejects EVIDENCE_LEDGER_PRODUCTION_CONFIRM even when empty string', () => {
      expect(() =>
        validateEnvironmentVariables({
          env: {
            EVIDENCE_LEDGER_PRODUCTION_CONFIRM: '',
          },
        })
      ).toThrow('prohibited_environment_variable_present');
    });

    it('26c. rejects inherited DATABASE_URL even when empty string', () => {
      expect(() =>
        validateEnvironmentVariables({
          env: {
            DATABASE_URL: '',
          },
        })
      ).toThrow('prohibited_environment_variable_present');
    });

    it('26d. rejects inherited EVIDENCE_LEDGER_MIGRATION_* even when empty string', () => {
      expect(() =>
        validateEnvironmentVariables({
          env: {
            EVIDENCE_LEDGER_MIGRATION_PORT: '',
          },
        })
      ).toThrow('prohibited_environment_variable_present: EVIDENCE_LEDGER_MIGRATION_PORT');

      expect(() =>
        validateEnvironmentVariables({
          env: {
            EVIDENCE_LEDGER_MIGRATION_DATABASE: 'buholex_evidence_disposable_test',
          },
        })
      ).toThrow('prohibited_environment_variable_present: EVIDENCE_LEDGER_MIGRATION_DATABASE');
    });

    it('26e. rejects inherited runtime URL variables even when empty string', () => {
      const runtimeUrls = [
        'DATABASE_API_URL',
        'DATABASE_WORKER_URL',
        'DATABASE_MIGRATION_URL',
        'EVIDENCE_LEDGER_DATABASE_URL',
      ];
      for (const urlVar of runtimeUrls) {
        expect(() =>
          validateEnvironmentVariables({
            env: {
              [urlVar]: '',
            },
          })
        ).toThrow(`prohibited_environment_variable_present: ${urlVar}`);
      }
    });

    it('26f. rejects relevant PG* routing and credential variables even when empty string', () => {
      const pgVars = [
        'PGHOST',
        'PGPORT',
        'PGUSER',
        'PGPASSWORD',
        'PGPASSFILE',
        'PGDATABASE',
        'PGSERVICE',
        'PGSERVICEFILE',
        'PGSSLMODE',
        'PGSSLCERT',
        'PGSSLKEY',
        'PGSSLROOTCERT',
        'PGCHANNELBINDING',
        'PGOPTIONS',
      ];
      for (const pgVar of pgVars) {
        expect(() =>
          validateEnvironmentVariables({
            env: {
              [pgVar]: '',
            },
          })
        ).toThrow(`prohibited_environment_variable_present: ${pgVar}`);
      }
    });

    it('27. rejects inherited EVIDENCE_LEDGER_TARGET_ENV even if staging or production', () => {
      expect(() =>
        validateEnvironmentVariables({
          env: {
            EVIDENCE_LEDGER_TARGET_ENV: 'production',
          },
        })
      ).toThrow('prohibited_environment_variable_present: EVIDENCE_LEDGER_TARGET_ENV');

      expect(() =>
        validateEnvironmentVariables({
          env: {
            EVIDENCE_LEDGER_TARGET_ENV: 'staging',
          },
        })
      ).toThrow('prohibited_environment_variable_present: EVIDENCE_LEDGER_TARGET_ENV');
    });

    it('28. reports inherited variable names without revealing secrets', () => {
      try {
        validateEnvironmentVariables({
          env: {
            DATABASE_URL: 'postgres://admin:SUPER_SECRET_PASSWORD@127.0.0.1:5433/db',
            PGPASSWORD: 'ANOTHER_SUPER_SECRET_PASSWORD',
          },
        });
        expect.unreachable('should have thrown');
      } catch (err) {
        expect(err).toBeInstanceOf(EvidenceLedgerPreflightError);
        const msg = (err as EvidenceLedgerPreflightError).message;
        expect(msg).toContain('DATABASE_URL');
        expect(msg).not.toContain('SUPER_SECRET_PASSWORD');
        expect(msg).not.toContain('ANOTHER_SUPER_SECRET_PASSWORD');
      }
    });
  });
});

describe('Hermes Evidence Ledger Authenticated Read-Only Database Preflight Tooling', () => {
  interface MockQueryOptions {
    db?: string;
    user?: string;
    host?: string;
    port?: number;
    dataDir?: string;
    rolsuper?: boolean;
    rolcanlogin?: boolean;
    ssl?: boolean;
    tlsVersion?: string;
    tlsCipher?: string;
    existingRoles?: string[];
    existingSchemas?: string[];
    existingRelations?: { relname: string; nspname: string; relkind: string }[];
    existingJournals?: { relname: string; nspname: string }[];
    existingProcs?: { proname: string; nspname: string }[];
  }

  function createMockPreflightSql(opts: MockQueryOptions = {}) {
    const {
      db = DEFAULT_DATABASE,
      user = DEFAULT_USER,
      host = '127.0.0.1',
      port = 5433,
      dataDir = TARGET_DATA_DIR,
      rolsuper = true,
      rolcanlogin = true,
      ssl = true,
      tlsVersion = 'TLSv1.3',
      tlsCipher = 'TLS_AES_256_GCM_SHA384',
      existingRoles = [],
      existingSchemas = [],
      existingRelations = [],
      existingJournals = [],
      existingProcs = [],
    } = opts;

    let transactionModeCalled = '';
    const executedQueries: string[] = [];

    const mockTx = (strings: TemplateStringsArray, ...values: unknown[]) => {
      const query = strings.reduce((acc, part, i) => acc + part + (values[i] !== undefined ? String(values[i]) : ''), '');
      executedQueries.push(query.trim());

      if (query.includes('current_database()')) {
        return Promise.resolve([{ db }]);
      }
      if (query.includes('CURRENT_USER AS user')) {
        return Promise.resolve([{ user }]);
      }
      if (query.includes('inet_server_addr()')) {
        return Promise.resolve([{ host, port }]);
      }
      if (query.includes('data_directory')) {
        return Promise.resolve([{ data_dir: dataDir }]);
      }
      if (query.includes('pg_roles') && query.includes('rolsuper')) {
        return Promise.resolve([{ rolsuper, rolcanlogin }]);
      }
      if (query.includes('pg_stat_ssl')) {
        return Promise.resolve([{ ssl, version: tlsVersion, cipher: tlsCipher }]);
      }
      if (query.includes('pg_proc')) {
        return Promise.resolve(existingProcs);
      }
      if (query.includes('__drizzle_migrations')) {
        return Promise.resolve(existingJournals);
      }
      if (query.includes('pg_class') && query.includes('pg_namespace')) {
        return Promise.resolve(existingRelations);
      }
      if (query.includes('pg_roles') && query.includes('evidence_ledger_owner')) {
        return Promise.resolve(existingRoles.map((r) => ({ rolname: r })));
      }
      if (query.includes('pg_namespace') && query.includes('information_schema')) {
        return Promise.resolve(existingSchemas.map((s) => ({ nspname: s })));
      }
      return Promise.resolve([]);
    };

    const mockSql = {
      begin: async (
        mode: string,
        fn: (tx: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<unknown>) => Promise<DatabaseConnectionDetails>
      ) => {
        transactionModeCalled = mode;
        return fn(mockTx);
      },
      end: async () => { },
      getTransactionMode: () => transactionModeCalled,
      getExecutedQueries: () => executedQueries,
    };

    return mockSql;
  }

  it('29. passes read-only database probe on clean disposable cluster', async () => {
    const mockSql = createMockPreflightSql();
    const res = await executeDatabasePreflightProbe({
      sqlClient: mockSql,
    });

    expect(res.readOnlyTransactionEnforced).toBe(true);
    expect(res.database).toBe(DEFAULT_DATABASE);
    expect(mockSql.getTransactionMode()).toBe('read only');
  });

  it('30. strictly enforces read-only transaction execution in probe', async () => {
    const mockSql = createMockPreflightSql();
    await executeDatabasePreflightProbe({
      sqlClient: mockSql,
    });

    expect(mockSql.getTransactionMode()).toBe('read only');
  });

  it('31. rejects database mismatch', async () => {
    const mockSql = createMockPreflightSql({ db: 'wrong_database_name' });
    await expect(
      executeDatabasePreflightProbe({
        sqlClient: mockSql,
      })
    ).rejects.toThrow('database_mismatch');
  });

  it('32. rejects administrator user mismatch', async () => {
    const mockSql = createMockPreflightSql({ user: 'postgres' });
    await expect(
      executeDatabasePreflightProbe({
        sqlClient: mockSql,
      })
    ).rejects.toThrow('user_mismatch');
  });

  it('33. rejects endpoint port mismatch (e.g. port 5432)', async () => {
    const mockSql = createMockPreflightSql({ port: 5432 });
    await expect(
      executeDatabasePreflightProbe({
        sqlClient: mockSql,
      })
    ).rejects.toThrow('endpoint_mismatch');
  });

  it('34. rejects non-disposable data directory (e.g. Program Files primary cluster)', async () => {
    const mockSql = createMockPreflightSql({
      dataDir: 'C:/Program Files/PostgreSQL/17/data',
    });
    await expect(
      executeDatabasePreflightProbe({
        sqlClient: mockSql,
      })
    ).rejects.toThrow('data_directory_mismatch');
  });

  it('34b. rejects data directory with matching substring in database preflight probe', async () => {
    const mockSql = createMockPreflightSql({
      dataDir: `${TARGET_DATA_DIR}_fake`,
    });
    await expect(
      executeDatabasePreflightProbe({
        sqlClient: mockSql,
      })
    ).rejects.toThrow('data_directory_mismatch');
  });

  it('35. rejects non-superuser or non-login role', async () => {
    const mockSql = createMockPreflightSql({ rolsuper: false });
    await expect(
      executeDatabasePreflightProbe({
        sqlClient: mockSql,
      })
    ).rejects.toThrow('insufficient_privileges');
  });

  it('36. rejects inactive TLS', async () => {
    const mockSql = createMockPreflightSql({ ssl: false });
    await expect(
      executeDatabasePreflightProbe({
        sqlClient: mockSql,
      })
    ).rejects.toThrow('tls_inactive');
  });

  it('37. rejects non-TLSv1.3 protocol', async () => {
    const mockSql = createMockPreflightSql({ tlsVersion: 'TLSv1.2' });
    await expect(
      executeDatabasePreflightProbe({
        sqlClient: mockSql,
      })
    ).rejects.toThrow('tls_version_mismatch');
  });

  it('38. rejects unexpected preexisting ledger roles', async () => {
    const mockSql = createMockPreflightSql({
      existingRoles: ['evidence_ledger_owner'],
    });
    await expect(
      executeDatabasePreflightProbe({
        sqlClient: mockSql,
      })
    ).rejects.toThrow('unexpected_ledger_roles_exist');
  });

  it('39. rejects unexpected preexisting user schemas', async () => {
    const mockSql = createMockPreflightSql({
      existingSchemas: ['custom_user_schema'],
    });
    await expect(
      executeDatabasePreflightProbe({
        sqlClient: mockSql,
      })
    ).rejects.toThrow('unexpected_user_schemas_exist');
  });

  it('39b. rejects unexpected user relations in public or other schemas', async () => {
    const mockSql = createMockPreflightSql({
      existingRelations: [{ relname: 'unexpected_table', nspname: 'public', relkind: 'r' }],
    });
    await expect(
      executeDatabasePreflightProbe({
        sqlClient: mockSql,
      })
    ).rejects.toThrow('unexpected_user_relations_exist');
  });

  it('39c. rejects unexpected sequence in public', async () => {
    const mockSql = createMockPreflightSql({
      existingRelations: [{ relname: 'orders_id_seq', nspname: 'public', relkind: 'S' }],
    });
    await expect(
      executeDatabasePreflightProbe({
        sqlClient: mockSql,
      })
    ).rejects.toThrow('unexpected_user_relations_exist');
  });

  it('39d. rejects unexpected index in public', async () => {
    const mockSql = createMockPreflightSql({
      existingRelations: [{ relname: 'idx_order_user', nspname: 'public', relkind: 'i' }],
    });
    await expect(
      executeDatabasePreflightProbe({
        sqlClient: mockSql,
      })
    ).rejects.toThrow('unexpected_user_relations_exist');
  });

  it('39e. rejects unexpected partitioned index or relation in user schema', async () => {
    const mockSql = createMockPreflightSql({
      existingRelations: [{ relname: 'idx_part_order', nspname: 'public', relkind: 'I' }],
    });
    await expect(
      executeDatabasePreflightProbe({
        sqlClient: mockSql,
      })
    ).rejects.toThrow('unexpected_user_relations_exist');
  });

  it('40. rejects preexisting migration journal table in any schema', async () => {
    const mockSql = createMockPreflightSql({
      existingJournals: [{ relname: '__drizzle_migrations', nspname: 'public' }],
    });
    await expect(
      executeDatabasePreflightProbe({
        sqlClient: mockSql,
      })
    ).rejects.toThrow('unexpected_migration_journal_exists');
  });

  it('41. rejects preexisting user routines and colliding functions', async () => {
    const mockSql = createMockPreflightSql({
      existingProcs: [{ proname: 'evidence_verify_dispatch', nspname: 'public' }],
    });
    await expect(
      executeDatabasePreflightProbe({
        sqlClient: mockSql,
      })
    ).rejects.toThrow('unexpected_user_routines_exist');
  });

  it('41b. rejects unauthorized target override via external options in operational CLI', async () => {
    await expect(
      runDatabasePreflight({
        host: '10.0.0.1',
      })
    ).rejects.toThrow('unauthorized_operational_option');

    await expect(
      runDatabasePreflight({
        port: 5432,
      })
    ).rejects.toThrow('unauthorized_operational_option');
  });

  it('41c. rejects mockSql injection attempt on operational CLI', async () => {
    await expect(
      runDatabasePreflight({
        mockSql: {},
      })
    ).rejects.toThrow('unauthorized_operational_option');
  });

  it('41d. rejects direct password injection into runDatabasePreflight', async () => {
    await expect(
      runDatabasePreflight({
        password: 'injected_password',
      })
    ).rejects.toThrow("unauthorized_operational_option: operational preflight does not accept 'password'");
  });

  it('41e. rejects mock filesystem injection into runDatabasePreflight', async () => {
    await expect(
      runDatabasePreflight({
        fsModule: {},
      })
    ).rejects.toThrow("unauthorized_operational_option: operational preflight does not accept 'fsModule'");
  });

  it('42. sanitizes error messages and redacts passwords and database URLs', () => {
    const rawError = 'Failed: :SUPER_SECRET_123@ and password=MY_SECRET and postgresql://hermes_test_admin:SUPER_SECRET_123@127.0.0.1:5433/db';
    const sanitized = sanitizePreflightErrorMessage(rawError);

    expect(sanitized).not.toContain('SUPER_SECRET_123');
    expect(sanitized).not.toContain('MY_SECRET');
    expect(sanitized).toContain(':[REDACTED_PASSWORD]@');
    expect(sanitized).toContain('password=[REDACTED]');
    expect(sanitized).toContain('[REDACTED_DATABASE_URL]');
  });

  it('42b. does not retain or expose raw driver errors containing secrets in details', async () => {
    const mockThrowingSql = {
      begin: async () => {
        throw new Error('FATAL: password authentication failed for user "hermes_test_admin" with password "SUPER_SECRET_VALUE" at postgresql://hermes_test_admin:SUPER_SECRET_VALUE@127.0.0.1:5433/db');
      },
      end: async () => { },
      getTransactionMode: () => '',
      getExecutedQueries: () => [],
    };

    let caughtError: EvidenceLedgerDatabasePreflightError | null = null;
    try {
      await executeDatabasePreflightProbe({
        sqlClient: mockThrowingSql,
      });
    } catch (err) {
      if (err instanceof EvidenceLedgerDatabasePreflightError) {
        caughtError = err;
      }
    }

    expect(caughtError).not.toBeNull();
    expect(caughtError?.message).not.toContain('SUPER_SECRET_VALUE');
    expect(caughtError?.details).toBeNull();
  });

  it('42c. a driver error containing an arbitrary synthetic secret cannot disclose that secret', async () => {
    const syntheticSecret = 'SYNTHETIC_DRIVER_LEAK_TOKEN_987654';
    const mockThrowingSql = {
      begin: async () => {
        throw new Error(`CRITICAL: unexpected database engine failure with payload ${syntheticSecret}`);
      },
      end: async () => { },
      getTransactionMode: () => '',
      getExecutedQueries: () => [],
    };

    let caughtError: EvidenceLedgerDatabasePreflightError | null = null;
    try {
      await executeDatabasePreflightProbe({
        sqlClient: mockThrowingSql,
      });
    } catch (err) {
      if (err instanceof EvidenceLedgerDatabasePreflightError) {
        caughtError = err;
      }
    }

    expect(caughtError).not.toBeNull();
    expect(caughtError?.category).toBe('DATABASE_CONNECTION_OR_QUERY_ERROR');
    expect(caughtError?.message).toBe('database_connection_or_query_failed: PostgreSQL query or connection execution failed');
    expect(caughtError?.message).not.toContain(syntheticSecret);
    expect(caughtError?.details).toBeNull();
  });

  it('43. loads SSL CA from raw PEM or file path and validates error categorization', () => {
    const pem = loadSslCa(TEST_CA_PEM);
    expect(pem).toContain('-----BEGIN CERTIFICATE-----');

    const emptyFs = createMockFs({});
    let thrownError: EvidenceLedgerDatabasePreflightError | null = null;
    try {
      loadSslCa('C:/missing/ca.crt', emptyFs);
    } catch (err) {
      if (err instanceof EvidenceLedgerDatabasePreflightError) {
        thrownError = err;
      }
    }
    expect(thrownError).not.toBeNull();
    expect(thrownError?.category).toBe('CONFIGURATION_ERROR');
  });

  it('43b. rejects non-interactive stdin in password prompt', async () => {
    const nonTtyStream: InteractiveTerminalStream = {
      isTTY: false,
      on() { return this; },
      removeListener() { return this; },
    };
    await expect(
      promptMaskedPassword('Prompt: ', nonTtyStream)
    ).rejects.toThrow('non_interactive_stdin_prohibited');
  });

  it('43c. rejects TTY stream missing setRawMode', async () => {
    const ttyWithoutRaw: InteractiveTerminalStream = {
      isTTY: true,
      on() { return this; },
      removeListener() { return this; },
    };
    await expect(
      promptMaskedPassword('Prompt: ', ttyWithoutRaw)
    ).rejects.toThrow('raw_mode_unsupported');
  });

  it('43d. handles terminal cancellation (Ctrl+C) and restores mode', async () => {
    const mockIn = new MockTtyInputStream();
    const mockOut = new MockOutputStream();

    const promise = promptMaskedPassword('Enter password: ', mockIn, mockOut);
    mockIn.emit('data', Buffer.from('\u0003'));

    await expect(promise).rejects.toThrow('password_prompt_cancelled_by_user');
    expect(mockIn.rawMode).toBe(false);
  });

  it('43e. handles terminal EOF (Ctrl+D) with empty input', async () => {
    const mockIn = new MockTtyInputStream();
    const mockOut = new MockOutputStream();

    const promise = promptMaskedPassword('Enter password: ', mockIn, mockOut);
    mockIn.emit('data', Buffer.from('\u0004'));

    await expect(promise).rejects.toThrow('password_prompt_aborted_eof');
    expect(mockIn.rawMode).toBe(false);
  });

  it('43f. rejects partial password followed by EOF (Ctrl+D)', async () => {
    const mockIn = new MockTtyInputStream();
    const mockOut = new MockOutputStream();

    const promise = promptMaskedPassword('Enter password: ', mockIn, mockOut);
    mockIn.emit('data', Buffer.from('partial_pass\u0004'));

    await expect(promise).rejects.toThrow('password_prompt_aborted_eof');
    expect(mockIn.rawMode).toBe(false);
  });

  it('43g. restores raw mode when terminal error is encountered', async () => {
    const mockIn = new MockTtyInputStream();
    const mockOut = new MockOutputStream();

    const promise = promptMaskedPassword('Enter password: ', mockIn, mockOut);
    mockIn.emit('error', new Error('Terminal pipe broken'));

    await expect(promise).rejects.toThrow('terminal_error_during_password_prompt');
    expect(mockIn.rawMode).toBe(false);
  });

  it('43h. failure loading CA does not expose password and ensures cleanup', async () => {
    const mockIn = new MockTtyInputStream();
    const mockOut = new MockOutputStream();

    const promise = runDatabasePreflight({
      inputStream: mockIn,
      outputStream: mockOut,
    });

    mockIn.emit('data', Buffer.from('SUPER_SECRET_OPERATOR_PASSWORD_123\r'));

    let caughtError: EvidenceLedgerDatabasePreflightError | null = null;
    try {
      await promise;
    } catch (err) {
      if (err instanceof EvidenceLedgerDatabasePreflightError) {
        caughtError = err;
      }
    }

    expect(caughtError).not.toBeNull();
    expect(caughtError?.category).toBe('CONFIGURATION_ERROR');
    expect(caughtError?.message).toContain('failed_to_load_ca');
    expect(caughtError?.message).not.toContain('SUPER_SECRET_OPERATOR_PASSWORD_123');
    expect(caughtError?.details).toBeNull();
  });

  it('43i. failure constructing database connection does not expose password and ensures cleanup', () => {
    const rawError = 'Failed to connect: password=SUPER_SECRET_OPERATOR_PASSWORD_456 at postgresql://hermes_test_admin:SUPER_SECRET_OPERATOR_PASSWORD_456@127.0.0.1:5433/db';
    const sanitized = sanitizePreflightErrorMessage(rawError);

    expect(sanitized).not.toContain('SUPER_SECRET_OPERATOR_PASSWORD_456');
    expect(sanitized).toContain('password=[REDACTED]');
    expect(sanitized).toContain('[REDACTED_DATABASE_URL]');
  });

  it('43j. a filesystem error containing a synthetic secret cannot disclose that secret', () => {
    const syntheticSecret = 'SYNTHETIC_FS_PATH_TOKEN_887766';
    const mockFsWithSecret = {
      existsSync: () => true,
      readFileSync: () => {
        throw new Error(`EACCES: permission denied, read ${syntheticSecret}`);
      },
    };

    let thrownError: EvidenceLedgerDatabasePreflightError | null = null;
    try {
      loadSslCa('C:/certs/ca.crt', mockFsWithSecret);
    } catch (err) {
      if (err instanceof EvidenceLedgerDatabasePreflightError) {
        thrownError = err;
      }
    }

    expect(thrownError).not.toBeNull();
    expect(thrownError?.category).toBe('CONFIGURATION_ERROR');
    expect(thrownError?.message).toBe('ssl_ca_file_unreadable: local CA certificate file could not be read');
    expect(thrownError?.message).not.toContain(syntheticSecret);
    expect(thrownError?.details).toBeNull();
  });

  it('43k. a client initialization error cannot disclose credentials', async () => {
    const syntheticPassword = 'SYNTHETIC_INIT_PASSWORD_443322';
    const mockIn = new MockTtyInputStream();
    const mockOut = new MockOutputStream();

    const promise = runDatabasePreflight({
      inputStream: mockIn,
      outputStream: mockOut,
    });

    mockIn.emit('data', Buffer.from(`${syntheticPassword}\r`));

    let caughtError: EvidenceLedgerDatabasePreflightError | null = null;
    try {
      await promise;
    } catch (err) {
      if (err instanceof EvidenceLedgerDatabasePreflightError) {
        caughtError = err;
      }
    }

    expect(caughtError).not.toBeNull();
    expect(caughtError?.message).not.toContain(syntheticPassword);
    expect(caughtError?.details).toBeNull();
  });

  it('43l. raw mode initially disabled is restored to disabled on successful password entry', async () => {
    const mockIn = new MockTtyInputStream();
    mockIn.isRaw = false;
    mockIn.rawMode = false;
    const mockOut = new MockOutputStream();

    const promise = promptMaskedPassword('Enter password: ', mockIn, mockOut);
    mockIn.emit('data', Buffer.from('correct_password\r'));

    const result = await promise;
    expect(result).toBe('correct_password');
    expect(mockIn.isRaw).toBe(false);
    expect(mockIn.rawMode).toBe(false);
  });

  it('43m. raw mode initially enabled is restored to enabled on successful password entry', async () => {
    const mockIn = new MockTtyInputStream();
    mockIn.isRaw = true;
    mockIn.rawMode = true;
    const mockOut = new MockOutputStream();

    const promise = promptMaskedPassword('Enter password: ', mockIn, mockOut);
    mockIn.emit('data', Buffer.from('correct_password\r'));

    const result = await promise;
    expect(result).toBe('correct_password');
    expect(mockIn.isRaw).toBe(true);
    expect(mockIn.rawMode).toBe(true);
  });

  it('43n. Ctrl+C and EOF restore previous terminal state when initially enabled', async () => {
    // Cancellation (Ctrl+C)
    const mockInCancel = new MockTtyInputStream();
    mockInCancel.isRaw = true;
    mockInCancel.rawMode = true;
    const mockOutCancel = new MockOutputStream();

    const promiseCancel = promptMaskedPassword('Enter password: ', mockInCancel, mockOutCancel);
    mockInCancel.emit('data', Buffer.from('\u0003'));

    await expect(promiseCancel).rejects.toThrow('password_prompt_cancelled_by_user');
    expect(mockInCancel.isRaw).toBe(true);
    expect(mockInCancel.rawMode).toBe(true);

    // EOF (Ctrl+D)
    const mockInEof = new MockTtyInputStream();
    mockInEof.isRaw = true;
    mockInEof.rawMode = true;
    const mockOutEof = new MockOutputStream();

    const promiseEof = promptMaskedPassword('Enter password: ', mockInEof, mockOutEof);
    mockInEof.emit('data', Buffer.from('\u0004'));

    await expect(promiseEof).rejects.toThrow('password_prompt_aborted_eof');
    expect(mockInEof.isRaw).toBe(true);
    expect(mockInEof.rawMode).toBe(true);
  });

  it('43o. terminal output failure cannot leave raw mode active', async () => {
    const mockIn = new MockTtyInputStream();
    mockIn.isRaw = false;
    mockIn.rawMode = false;
    const mockOut = new MockOutputStream();
    mockOut.failWrite = true;

    await expect(
      promptMaskedPassword('Enter password: ', mockIn, mockOut)
    ).rejects.toThrow('terminal_output_failed');

    expect(mockIn.isRaw).toBe(false);
    expect(mockIn.rawMode).toBe(false);
  });

  it('43p. terminal initialization failure is handled safely', async () => {
    const mockIn = new MockTtyInputStream();
    mockIn.failSetRawMode = true;
    const mockOut = new MockOutputStream();

    await expect(
      promptMaskedPassword('Enter password: ', mockIn, mockOut)
    ).rejects.toThrow('failed_to_initialize_raw_terminal');
  });

  it('43q. terminal restoration failure is handled safely and never silently declared successful', async () => {
    const mockIn = new MockTtyInputStream();
    const mockOut = new MockOutputStream();

    const promise = promptMaskedPassword('Enter password: ', mockIn, mockOut);
    mockIn.failSetRawMode = true;
    mockIn.emit('data', Buffer.from('valid_password\r'));

    await expect(promise).rejects.toThrow('terminal_restoration_failed');
  });

  it('43r. listener cleanup occurs on success and failure', async () => {
    // Success path
    const mockInSuccess = new MockTtyInputStream();
    const mockOutSuccess = new MockOutputStream();

    const promiseSuccess = promptMaskedPassword('Enter: ', mockInSuccess, mockOutSuccess);
    mockInSuccess.emit('data', Buffer.from('pwd\r'));
    await promiseSuccess;

    expect(mockInSuccess.listenerCount('data')).toBe(0);
    expect(mockInSuccess.listenerCount('error')).toBe(0);
    expect(mockInSuccess.listenerCount('end')).toBe(0);

    // Failure path
    const mockInFail = new MockTtyInputStream();
    const mockOutFail = new MockOutputStream();

    const promiseFail = promptMaskedPassword('Enter: ', mockInFail, mockOutFail);
    mockInFail.emit('data', Buffer.from('\u0003'));
    await expect(promiseFail).rejects.toThrow();

    expect(mockInFail.listenerCount('data')).toBe(0);
    expect(mockInFail.listenerCount('error')).toBe(0);
    expect(mockInFail.listenerCount('end')).toBe(0);
  });

  it('43s. no plaintext credential appears in test output', async () => {
    const mockIn = new MockTtyInputStream();
    const mockOut = new MockOutputStream();
    const secretPassword = 'SUPER_SECRET_PLAINTEXT_123';

    const promise = promptMaskedPassword('Enter password: ', mockIn, mockOut);
    mockIn.emit('data', Buffer.from(`${secretPassword}\r`));
    const result = await promise;

    expect(result).toBe(secretPassword);
    expect(mockOut.written).not.toContain(secretPassword);
    expect(mockOut.written).toContain('*'.repeat(secretPassword.length));
  });

  it('43t. failure writing the first masked character cancels prompt and rejects with terminal_output_failed', async () => {
    const mockIn = new MockTtyInputStream();
    const mockOut = new MockOutputStream();
    mockOut.failOnFirstMasked = true;

    const promise = promptMaskedPassword('Enter password: ', mockIn, mockOut);
    mockIn.emit('data', Buffer.from('a'));

    await expect(promise).rejects.toThrow('terminal_output_failed');
    expect(mockIn.isRaw).toBe(false);
    expect(mockIn.listenerCount('data')).toBe(0);
    expect(mockIn.listenerCount('error')).toBe(0);
    expect(mockIn.listenerCount('end')).toBe(0);
  });

  it('43u. failure writing a later masked character cancels prompt and rejects with terminal_output_failed', async () => {
    const mockIn = new MockTtyInputStream();
    const mockOut = new MockOutputStream();
    mockOut.failOnLaterMasked = true;

    const promise = promptMaskedPassword('Enter password: ', mockIn, mockOut);
    mockIn.emit('data', Buffer.from('a'));
    expect(mockOut.written).toContain('*');
    mockIn.emit('data', Buffer.from('b'));

    await expect(promise).rejects.toThrow('terminal_output_failed');
    expect(mockIn.isRaw).toBe(false);
    expect(mockIn.listenerCount('data')).toBe(0);
  });

  it('43v. failure writing a backspace sequence cancels prompt and rejects with terminal_output_failed', async () => {
    const mockIn = new MockTtyInputStream();
    const mockOut = new MockOutputStream();
    mockOut.failOnBackspace = true;

    const promise = promptMaskedPassword('Enter password: ', mockIn, mockOut);
    mockIn.emit('data', Buffer.from('x'));
    mockIn.emit('data', Buffer.from('\b'));

    await expect(promise).rejects.toThrow('terminal_output_failed');
    expect(mockIn.isRaw).toBe(false);
    expect(mockIn.listenerCount('data')).toBe(0);
  });

  it('43w. failure writing newline after password entry cancels prompt and never resolves password', async () => {
    const mockIn = new MockTtyInputStream();
    const mockOut = new MockOutputStream();
    mockOut.failOnNewline = true;

    const promise = promptMaskedPassword('Enter password: ', mockIn, mockOut);
    let resolved = false;
    promise.then(() => { resolved = true; }).catch(() => {});

    mockIn.emit('data', Buffer.from('secretPassword123\r'));

    await expect(promise).rejects.toThrow('terminal_output_failed');
    expect(resolved).toBe(false);
    expect(mockIn.isRaw).toBe(false);
    expect(mockIn.listenerCount('data')).toBe(0);
  });

  it('43x. no password resolution after any output failure and subsequent input cannot resolve', async () => {
    const mockIn = new MockTtyInputStream();
    const mockOut = new MockOutputStream();
    mockOut.failOnFirstMasked = true;

    let settledValue: string | null = null;
    const promise = promptMaskedPassword('Enter password: ', mockIn, mockOut);
    promise.then((v) => { settledValue = v; }).catch(() => {});

    mockIn.emit('data', Buffer.from('firstChar'));
    await expect(promise).rejects.toThrow('terminal_output_failed');

    // Subsequent input chunks cannot resolve or alter settled state
    mockIn.emit('data', Buffer.from('laterPassword\r'));
    expect(settledValue).toBeNull();
  });

  it('43y. setRawMode(true) changes state and then throws triggers safe raw mode restoration', async () => {
    const mockIn = new MockTtyInputStream();
    mockIn.isRaw = false;
    mockIn.rawMode = false;
    mockIn.changeStateThenThrowOnSetRawMode = true;
    const mockOut = new MockOutputStream();

    await expect(
      promptMaskedPassword('Enter password: ', mockIn, mockOut)
    ).rejects.toThrow('failed_to_initialize_raw_terminal');

    // Terminal must have been restored back to false
    expect(mockIn.isRaw).toBe(false);
    expect(mockIn.rawMode).toBe(false);
  });

  it('43z. attempted raw mode recovery after ambiguous activation rejects with terminal_restoration_failed if restoration fails', async () => {
    const mockIn = new MockTtyInputStream();
    mockIn.isRaw = false;
    mockIn.rawMode = false;
    mockIn.changeStateThenThrowOnSetRawMode = true;
    mockIn.failRestore = true;
    const mockOut = new MockOutputStream();

    await expect(
      promptMaskedPassword('Enter password: ', mockIn, mockOut)
    ).rejects.toThrow('terminal_restoration_failed');

    // Terminal could not be restored and OS failed; state remains unconfirmed
    expect(mockIn.isRaw).toBe(true);
  });

  it('43aa. failure removing one listener does not skip removing remaining listeners', async () => {
    const mockIn = new MockTtyInputStream();
    mockIn.failRemoveListenerType = 'data';
    const mockOut = new MockOutputStream();

    const promise = promptMaskedPassword('Enter password: ', mockIn, mockOut);
    mockIn.emit('data', Buffer.from('valid_pw\r'));

    await expect(promise).rejects.toThrow('terminal_cleanup_failed');
    expect(mockIn.removeListenerCalls).toEqual(['data', 'error', 'end']);
    expect(mockIn.listenerCount('error')).toBe(0);
    expect(mockIn.listenerCount('end')).toBe(0);
  });

  it('43ab. cleanup failure cannot produce a successful result even with valid password entry', async () => {
    const mockIn = new MockTtyInputStream();
    mockIn.failRemoveListenerType = 'error';
    const mockOut = new MockOutputStream();

    let resolved = false;
    const promise = promptMaskedPassword('Enter password: ', mockIn, mockOut);
    promise.then(() => { resolved = true; }).catch(() => {});

    mockIn.emit('data', Buffer.from('secret_valid_pass\r'));

    await expect(promise).rejects.toThrow('terminal_cleanup_failed');
    expect(resolved).toBe(false);
  });

  it('43ac. all reported errors across output and terminal failure paths remain free of synthetic secrets', async () => {
    const secret = 'SYNTHETIC_TEST_SECRET_987654321';

    // Output write failure path
    const mockIn1 = new MockTtyInputStream();
    const mockOut1 = new MockOutputStream();
    mockOut1.failOnNewline = true;
    const promise1 = promptMaskedPassword('Enter: ', mockIn1, mockOut1);
    mockIn1.emit('data', Buffer.from(`${secret}\r`));
    await expect(promise1).rejects.toSatisfy((err: unknown) => {
      return err instanceof Error && !err.message.includes(secret);
    });

    // Listener cleanup failure path
    const mockIn2 = new MockTtyInputStream();
    mockIn2.failRemoveListenerType = 'data';
    const mockOut2 = new MockOutputStream();
    const promise2 = promptMaskedPassword('Enter: ', mockIn2, mockOut2);
    mockIn2.emit('data', Buffer.from(`${secret}\r`));
    await expect(promise2).rejects.toSatisfy((err: unknown) => {
      return err instanceof Error && !err.message.includes(secret);
    });

    // Terminal restoration failure path
    const mockIn3 = new MockTtyInputStream();
    mockIn3.failRestore = true;
    const mockOut3 = new MockOutputStream();
    const promise3 = promptMaskedPassword('Enter: ', mockIn3, mockOut3);
    mockIn3.emit('data', Buffer.from(`${secret}\r`));
    await expect(promise3).rejects.toSatisfy((err: unknown) => {
      return err instanceof Error && !err.message.includes(secret);
    });
  });

  it('43ad. ordinary writable backpressure returning false is not treated as an exception', async () => {
    const mockIn = new MockTtyInputStream();
    const mockOut = new MockOutputStream();
    mockOut.returnBackpressure = true;

    const promise = promptMaskedPassword('Enter password: ', mockIn, mockOut);
    mockIn.emit('data', Buffer.from('backpressure_pass\r'));

    const result = await promise;
    expect(result).toBe('backpressure_pass');
  });

  it('44. executes evaluateOfflinePreflightForTest orchestrator successfully with valid mock dependencies', async () => {
    const dataDir = DEFAULT_DATA_DIR;
    const repoPath = EXPECTED_REPO_ROOT;
    const sslDir = 'C:/ssl';

    const mockFs = createMockFs({
      [`${dataDir}/PG_VERSION`]: '17\n',
      [`${dataDir}/postmaster.pid`]: `10736\n${dataDir}\n1731550000\n5433\n/tmp\n127.0.0.1\n`,
      [`${dataDir}/postgresql.conf`]: Buffer.from('mock_conf_content'),
      [`${dataDir}/pg_hba.conf`]: Buffer.from('mock_hba_content'),
      [`${sslDir}/ca.crt`]: TEST_CA_PEM,
      [`${sslDir}/server.crt`]: TEST_SERVER_PEM,
      [`${repoPath}/database/evidence-ledger/migrations/0000_evidence_dispatch_ledger.sql`]: Buffer.from('content_0000'),
      [`${repoPath}/database/evidence-ledger/migrations/0001_evidence_dispatch_ledger_privileges.sql`]: Buffer.from('content_0001'),
      [`${repoPath}/database/evidence-ledger/migrations/0002_evidence_dispatch_ledger_registration_lock.sql`]: Buffer.from('content_0002'),
      [`${repoPath}/database/evidence-ledger/migrations/meta/_journal.json`]: Buffer.from('content_journal'),
    });

    const mockCrypto = {
      ...crypto,
      createHash: () => ({
        update: (buf: Buffer) => ({
          digest: () => {
            const str = buf.toString();
            if (str === 'mock_conf_content') return EXPECTED_POSTGRESQL_CONF_HASH;
            if (str === 'mock_hba_content') return EXPECTED_PG_HBA_CONF_HASH;
            if (str === 'content_0000') return EXPECTED_MIGRATION_HASHES['database/evidence-ledger/migrations/0000_evidence_dispatch_ledger.sql'];
            if (str === 'content_0001') return EXPECTED_MIGRATION_HASHES['database/evidence-ledger/migrations/0001_evidence_dispatch_ledger_privileges.sql'];
            if (str === 'content_0002') return EXPECTED_MIGRATION_HASHES['database/evidence-ledger/migrations/0002_evidence_dispatch_ledger_registration_lock.sql'];
            if (str === 'content_journal') return EXPECTED_MIGRATION_HASHES['database/evidence-ledger/migrations/meta/_journal.json'];
            return 'unexpected_hash';
          },
        }),
      }),
    };

    const mockGit = (sub: string, args: string[] = []) => {
      if (sub === 'rev-parse' && args[0] === '--show-toplevel') return repoPath;
      if (sub === 'branch') return 'main';
      if (sub === 'rev-parse' && args[0] === 'HEAD') return EXPECTED_HEAD;
      if (sub === 'status') return '';
      return '';
    };

    const mockExec = (cmd: string, args: string[] = []) => {
      const full = args.join(' ');
      if (full.includes('IsInRole')) return 'False';
      if (full.includes('Win32_Process')) {
        return JSON.stringify({
          ProcessId: 10736,
          ExecutablePath: EXPECTED_POSTGRES_EXE,
          CommandLine: `"${EXPECTED_POSTGRES_EXE}" -D "${dataDir}"`,
          Owner: 'USER',
        });
      }
      if (full.includes('LocalPort 5433')) {
        return JSON.stringify({ LocalAddress: '127.0.0.1', LocalPort: 5433, OwningProcess: 10736 });
      }
      if (full.includes('postgresql-x64-17')) {
        return JSON.stringify({ Status: 4, ServiceName: 'postgresql-x64-17' });
      }
      if (full.includes('LocalPort 5432')) {
        return JSON.stringify({ OwningProcess: 6844 });
      }
      return '';
    };

    const report = await evaluateOfflinePreflightForTest({
      repoPath,
      expectedRepoRoot: repoPath,
      dataDir,
      sslDir,
      fsModule: mockFs,
      cryptoModule: mockCrypto,
      gitCommand: mockGit,
      execCommand: mockExec,
      env: {},
    });

    expect(report.status).toBe('passed');
    expect(report.postmaster.postmasterPid).toBe(10736);
    expect(report.environment.productionConfirmAbsent).toBe(true);

    const customErr = new EvidenceLedgerPreflightError('test_error', { category: 'TEST_CAT' });
    expect(customErr.category).toBe('TEST_CAT');
  });

  it('45. rejects injected gitCommand in parameter-free operational entrypoint runOfflinePreflight', async () => {
    await expect(
      runOfflinePreflight({
        gitCommand: () => '',
      })
    ).rejects.toThrow('unauthorized_operational_option');
  });

  it('46. rejects injected execCommand in parameter-free operational entrypoint runOfflinePreflight', async () => {
    await expect(
      runOfflinePreflight({
        execCommand: () => '',
      })
    ).rejects.toThrow('unauthorized_operational_option');
  });

  it('47. rejects mode selection in parameter-free operational entrypoint runOfflinePreflight', async () => {
    await expect(
      runOfflinePreflight({
        mode: 'development',
      })
    ).rejects.toThrow('unauthorized_operational_option');
  });

  it('48. rejects repoPath or expectedRepoRoot in parameter-free operational entrypoint runOfflinePreflight', async () => {
    await expect(
      runOfflinePreflight({
        expectedRepoRoot: 'C:/other',
      })
    ).rejects.toThrow('unauthorized_operational_option');
  });
});
