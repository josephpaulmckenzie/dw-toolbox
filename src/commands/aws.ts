/**
 * AWS inspection and explicitly gated backup operations. Prefer read-only inventory commands; resource creation requires an interactive exact-phrase confirmation.
 */
import { commandOutput } from '../core/command.js';
import { runProcess } from '../core/process.js';
import { createInterface } from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
const regionDefault = () => process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'us-east-2';
async function aws(args: readonly string[]): Promise<number> {
  return (await runProcess('aws', args, process.cwd())).code;
}
/** Show the active AWS caller identity and effective CLI configuration. */
export async function awsWhoami(): Promise<number> {
  process.stdout.write(
    `AWS profile: ${process.env.AWS_PROFILE || 'default'}\nRegion: ${process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'not set'}\n`,
  );
  let c = await aws(['sts', 'get-caller-identity', '--output', 'table']);
  if (c !== 0) return c;
  process.stdout.write('\nEffective CLI configuration:\n');
  return aws(['configure', 'list']);
}
/** Inventory caller identity, selected CloudFormation stacks, Lambda functions, and S3 bucket names. */
export async function awsAudit(region = regionDefault()): Promise<number> {
  process.stdout.write(`AWS read-only audit — region ${region}\n`);
  for (const [label, args] of [
    ['Identity', ['sts', 'get-caller-identity', '--output', 'json']],
    [
      'CloudFormation stacks',
      [
        'cloudformation',
        'list-stacks',
        '--region',
        region,
        '--stack-status-filter',
        'CREATE_COMPLETE',
        'UPDATE_COMPLETE',
        'UPDATE_ROLLBACK_COMPLETE',
        '--query',
        'StackSummaries[].{Name:StackName,Status:StackStatus,Updated:LastUpdatedTime}',
        '--output',
        'table',
      ],
    ],
    [
      'Lambda functions',
      [
        'lambda',
        'list-functions',
        '--region',
        region,
        '--max-items',
        '50',
        '--query',
        'Functions[].{Name:FunctionName,Runtime:Runtime,Modified:LastModified}',
        '--output',
        'table',
      ],
    ],
    [
      'S3 bucket names',
      ['s3api', 'list-buckets', '--query', 'Buckets[].Name', '--output', 'table'],
    ],
  ] as const) {
    process.stdout.write(label + ':\n');
    const c = await aws(args);
    if (c !== 0) return c;
  }
  process.stdout.write('Read-only audit complete. No secrets or resources modified.\n');
  return 0;
}
/** Describe one CloudFormation stack and recent events without executing a change set. */
export async function awsStack(name: string, region = regionDefault()): Promise<number> {
  if (!name) throw new Error('Usage: dw aws-stack STACK_NAME [REGION]');
  let c = await aws([
    'cloudformation',
    'describe-stacks',
    '--stack-name',
    name,
    '--region',
    region,
    '--query',
    'Stacks[0].{Name:StackName,Status:StackStatus,Reason:StackStatusReason,Created:CreationTime,Updated:LastUpdatedTime,Outputs:Outputs,Parameters:Parameters}',
    '--output',
    'json',
  ]);
  if (c !== 0) return c;
  process.stdout.write('\nRecent stack events:\n');
  return aws([
    'cloudformation',
    'describe-stack-events',
    '--stack-name',
    name,
    '--region',
    region,
    '--max-items',
    '25',
    '--query',
    'StackEvents[].{Time:Timestamp,Resource:LogicalResourceId,Type:ResourceType,Status:ResourceStatus,Reason:ResourceStatusReason}',
    '--output',
    'table',
  ]);
}
/** Inspect Lambda configuration and best-effort log-stream metadata without reading log contents. */
export async function awsLambda(name: string, region = regionDefault()): Promise<number> {
  if (!name) throw new Error('Usage: dw aws-lambda FUNCTION_NAME [REGION]');
  const c = await aws([
    'lambda',
    'get-function-configuration',
    '--function-name',
    name,
    '--region',
    region,
    '--query',
    '{Name:FunctionName,Runtime:Runtime,Handler:Handler,Role:Role,Timeout:Timeout,Memory:MemorySize,LastModified:LastModified,State:State,LastUpdateStatus:LastUpdateStatus,EnvironmentKeys:keys(Environment.Variables)}',
    '--output',
    'json',
  ]);
  if (c !== 0) return c;
  process.stdout.write('\nRecent log streams (if the role permits):\n');
  try {
    const logs = await commandOutput('aws', [
      'logs',
      'describe-log-streams',
      '--log-group-name',
      '/aws/lambda/' + name,
      '--region',
      region,
      '--order-by',
      'LastEventTime',
      '--descending',
      '--limit',
      '5',
      '--query',
      'logStreams[].{Name:logStreamName,LastEvent:lastEventTimestamp}',
      '--output',
      'table',
    ]);
    process.stdout.write(logs + '\n');
  } catch {
    process.stdout.write('Log streams unavailable or access denied.\n');
  }
  return 0;
}
/** Require a valid HTTPS URL without embedded credentials for the bounded endpoint diagnostic. */
export function validateAwsApiUrl(value: string): URL {
  let parsed: URL;
  try {
    if (!value.toLowerCase().startsWith('https://')) throw new Error('scheme');
    parsed = new URL(value);
  } catch {
    throw new Error('Refusing non-HTTPS URL. Supply an https:// endpoint.');
  }
  if (parsed.protocol !== 'https:' || !parsed.hostname || parsed.username || parsed.password)
    throw new Error(
      'Refusing non-HTTPS URL. Supply an https:// endpoint without embedded credentials.',
    );
  return parsed;
}
/** Validate a Cost Explorer lookback window as an integer from 1 through 90 days. */
export function validateCostDays(daysText: string): number {
  if (!/^\d+$/.test(daysText) || Number(daysText) < 1 || Number(daysText) > 90)
    throw new Error('Usage: dw aws-cost [DAYS: 1..90]');
  return Number(daysText);
}
/** Make a bounded HTTPS request and restrict redirects to HTTPS destinations. */
export async function awsApi(url: string): Promise<number> {
  validateAwsApiUrl(url);
  return (
    await runProcess(
      'curl',
      [
        '--fail',
        '--show-error',
        '--silent',
        '--location',
        '--proto-redir',
        '=https',
        '--max-time',
        '20',
        '--write-out',
        '\nHTTP %{http_code} | %{time_total}s | %{url_effective}\n',
        url,
      ],
      process.cwd(),
    )
  ).code;
}
/** Inventory IAM account, role, and local-policy metadata without retrieving policy documents or keys. */
export async function awsIam(): Promise<number> {
  for (const args of [
    ['sts', 'get-caller-identity', '--output', 'table'],
    ['iam', 'get-account-summary', '--output', 'table'],
    [
      'iam',
      'list-roles',
      '--max-items',
      '100',
      '--query',
      'Roles[].{Name:RoleName,Created:CreateDate,Path:Path}',
      '--output',
      'table',
    ],
    [
      'iam',
      'list-policies',
      '--scope',
      'Local',
      '--max-items',
      '100',
      '--query',
      'Policies[].{Name:PolicyName,Arn:Arn,Updated:UpdateDate,Attached:AttachmentCount}',
      '--output',
      'table',
    ],
  ]) {
    const c = await aws(args);
    if (c !== 0) return c;
    process.stdout.write('\n');
  }
  process.stdout.write(
    'IAM metadata only; no policy documents, credentials, or access keys retrieved.\n',
  );
  return 0;
}
/** Query monthly unblended service costs over a recent date range of 1–90 days. */
export async function awsCost(daysText = '30'): Promise<number> {
  const days = validateCostDays(daysText);
  const end = new Date().toISOString().slice(0, 10);
  const startDate = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  process.stdout.write(
    `AWS cost summary: ${startDate} through ${end} (Cost Explorer data can lag)\n`,
  );
  return aws([
    'ce',
    'get-cost-and-usage',
    '--time-period',
    `Start=${startDate},End=${end}`,
    '--granularity',
    'MONTHLY',
    '--metrics',
    'UnblendedCost',
    '--group-by',
    'Type=DIMENSION,Key=SERVICE',
    '--query',
    'ResultsByTime[].{Start:TimePeriod.Start,End:TimePeriod.End,Services:Groups[].{Service:Keys[0],Amount:Metrics.UnblendedCost.Amount,Unit:Metrics.UnblendedCost.Unit}}',
    '--output',
    'json',
  ]);
}
/** Describe a CloudFormation change set without executing or approving it. */
export async function awsChangeSet(name: string, region = regionDefault()): Promise<number> {
  if (!name) throw new Error('Usage: dw aws-changeset CHANGE_SET_NAME [REGION]');
  process.stdout.write('Inspecting change set only. This command will NOT execute it.\n');
  return aws([
    'cloudformation',
    'describe-change-set',
    '--change-set-name',
    name,
    '--region',
    region,
    '--query',
    '{Name:ChangeSetName,Stack:StackName,Status:Status,Execution:ExecutionStatus,Reason:StatusReason,Changes:Changes[].{Action:ResourceChange.Action,LogicalId:ResourceChange.LogicalResourceId,Type:ResourceChange.ResourceType,Replacement:ResourceChange.Replacement,Scope:ResourceChange.Scope}}',
    '--output',
    'json',
  ]);
}
/** Creates an on-demand table backup only after exact interactive confirmation. */
export async function awsDynamoBackup(table: string, region = regionDefault()): Promise<number> {
  if (!table) throw new Error('Usage: dw aws-dynamodb-backup TABLE_NAME [REGION]');
  const account = await commandOutput('aws', [
    'sts',
    'get-caller-identity',
    '--query',
    'Account',
    '--output',
    'text',
  ]);
  const arn = await commandOutput('aws', [
    'dynamodb',
    'describe-table',
    '--table-name',
    table,
    '--region',
    region,
    '--query',
    'Table.TableArn',
    '--output',
    'text',
  ]);
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}Z$/, 'Z');
  const backupName = `${table}-manual-${stamp}`;
  process.stdout.write(
    `AWS account: ${account}\nRegion: ${region}\nTable: ${table}\nTable ARN: ${arn}\nBackup name: ${backupName}\n\nThis creates a billable on-demand DynamoDB backup. It does not alter the table.\n`,
  );
  if (!input.isTTY) {
    process.stdout.write('Cancelled: interactive confirmation is required.\n');
    return 0;
  }
  const rl = createInterface({ input, output });
  try {
    const answer = await rl.question('Type CREATE BACKUP to confirm: ');
    if (answer !== 'CREATE BACKUP') {
      process.stdout.write('Cancelled.\n');
      return 0;
    }
  } finally {
    rl.close();
  }
  return aws([
    'dynamodb',
    'create-backup',
    '--table-name',
    table,
    '--backup-name',
    backupName,
    '--region',
    region,
    '--query',
    'BackupDetails.{Name:BackupName,Arn:BackupArn,Status:BackupStatus,Created:BackupCreationDateTime}',
    '--output',
    'table',
  ]);
}
/** Inspect S3 versioning/lifecycle metadata and DynamoDB point-in-time recovery status. */
export async function awsBackupInventory(region = regionDefault()): Promise<number> {
  process.stdout.write('S3 bucket backup-related settings (metadata only)\n');
  const names = (
    await commandOutput('aws', [
      's3api',
      'list-buckets',
      '--query',
      'Buckets[].Name',
      '--output',
      'text',
    ])
  )
    .split(/\s+/)
    .filter(Boolean);
  for (const b of names) {
    process.stdout.write('\nBucket: ' + b + '\n');
    const versioning = await aws([
      's3api',
      'get-bucket-versioning',
      '--bucket',
      b,
      '--output',
      'json',
    ]);
    if (versioning !== 0) return versioning;
    try {
      const lifecycle = await commandOutput('aws', [
        's3api',
        'get-bucket-lifecycle-configuration',
        '--bucket',
        b,
        '--query',
        'Rules[].{ID:ID,Status:Status,Prefix:Filter.Prefix,Expiration:Expiration,Noncurrent:NoncurrentVersionExpiration}',
        '--output',
        'json',
      ]);
      process.stdout.write(lifecycle + '\n');
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/NoSuchLifecycleConfiguration/.test(message)) {
        process.stdout.write('No lifecycle configuration\n');
      } else throw error;
    }
  }
  process.stdout.write('\nDynamoDB point-in-time recovery:\n');
  const tables = (
    await commandOutput('aws', [
      'dynamodb',
      'list-tables',
      '--region',
      region,
      '--query',
      'TableNames[]',
      '--output',
      'text',
    ])
  )
    .split(/\s+/)
    .filter((x) => x && x !== 'None');
  for (const t of tables) {
    const c = await aws([
      'dynamodb',
      'describe-continuous-backups',
      '--table-name',
      t,
      '--region',
      region,
      '--query',
      '{Table:ContinuousBackupsDescription.TableName,Status:ContinuousBackupsDescription.PointInTimeRecoveryDescription.PointInTimeRecoveryStatus,Earliest:ContinuousBackupsDescription.PointInTimeRecoveryDescription.EarliestRestorableDateTime,Latest:ContinuousBackupsDescription.PointInTimeRecoveryDescription.LatestRestorableDateTime}',
      '--output',
      'table',
    ]);
    if (c !== 0) return c;
  }
  process.stdout.write('Inventory only; no backup settings were changed.\n');
  return 0;
}
/** Inventory DynamoDB PITR, AWS Backup recovery points, and S3 versioning metadata. */
export async function awsRecoveryInventory(region = regionDefault()): Promise<number> {
  let c = await aws(['sts', 'get-caller-identity', '--output', 'table']);
  if (c !== 0) return c;
  process.stdout.write('\nDynamoDB continuous backups:\n');
  const tables = (
    await commandOutput('aws', [
      'dynamodb',
      'list-tables',
      '--region',
      region,
      '--query',
      'TableNames[]',
      '--output',
      'text',
    ])
  )
    .split(/\s+/)
    .filter((x) => x && x !== 'None');
  for (const t of tables) {
    const c = await aws([
      'dynamodb',
      'describe-continuous-backups',
      '--table-name',
      t,
      '--region',
      region,
      '--query',
      '{Table:ContinuousBackupsDescription.TableName,PITR:ContinuousBackupsDescription.PointInTimeRecoveryDescription.PointInTimeRecoveryStatus,Earliest:ContinuousBackupsDescription.PointInTimeRecoveryDescription.EarliestRestorableDateTime,Latest:ContinuousBackupsDescription.PointInTimeRecoveryDescription.LatestRestorableDateTime}',
      '--output',
      'table',
    ]);
    if (c !== 0) return c;
  }
  process.stdout.write('\nAWS Backup vaults and recovery points:\n');
  const vaults = await commandOutput('aws', [
    'backup',
    'list-backup-vaults',
    '--region',
    region,
    '--query',
    'BackupVaultList[].BackupVaultName',
    '--output',
    'text',
  ]);
  for (const v of vaults.split(/\s+/).filter((x) => x && x !== 'None')) {
    const c = await aws([
      'backup',
      'list-recovery-points-by-backup-vault',
      '--backup-vault-name',
      v,
      '--region',
      region,
      '--query',
      'RecoveryPoints[].{Resource:ResourceName,Type:ResourceType,Status:Status,Created:CreationDate,Expiry:CalculatedLifecycle.DeleteAt}',
      '--output',
      'table',
    ]);
    if (c !== 0) return c;
  }
  process.stdout.write('\nS3 buckets:\n');
  const buckets = (
    await commandOutput('aws', [
      's3api',
      'list-buckets',
      '--query',
      'Buckets[].Name',
      '--output',
      'text',
    ])
  )
    .split(/\s+/)
    .filter(Boolean);
  for (const b of buckets) {
    process.stdout.write(b + ': ');
    const c = await aws([
      's3api',
      'get-bucket-versioning',
      '--bucket',
      b,
      '--query',
      '{Versioning:Status,MFADelete:MFADelete}',
      '--output',
      'json',
    ]);
    if (c !== 0) return c;
  }
  process.stdout.write('Inventory only; no backup policy or resource was changed.\n');
  return 0;
}
