import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  disableResourceTypeMatchCache,
  enableResourceTypeMatchCache,
  ResourceTypeMatchCache,
  type ResourceTypeMatchCacheProvider
} from './index.js'
import {
  mostSpecificMatchingResourceTypePatterns,
  resourceStringMatchesResourceTypePattern
} from './resourceTypes.js'

describe('optional shared resource type match cache', () => {
  afterEach(() => {
    disableResourceTypeMatchCache()
    vi.restoreAllMocks()
  })

  it('uses the cache only when enabled, including through the specificity helper', () => {
    //Given a resource, matching type, and a spy on the real cache
    const spy = vi.spyOn(ResourceTypeMatchCache.prototype, 'getOrCompute')
    const resource = 'arn:aws:s3:::example'
    const pattern = 'arn:${Partition}:s3:::${BucketName}'
    disableResourceTypeMatchCache()

    //When matching before, during, and after caching
    expect(resourceStringMatchesResourceTypePattern(resource, pattern)).toBe(true)
    expect(spy).not.toHaveBeenCalled()
    enableResourceTypeMatchCache(new ResourceTypeMatchCache(2))
    expect(mostSpecificMatchingResourceTypePatterns(resource, [pattern])).toEqual([pattern])
    expect(resourceStringMatchesResourceTypePattern(resource, pattern)).toBe(true)
    expect(spy).toHaveBeenCalledTimes(2)
    disableResourceTypeMatchCache()
    expect(resourceStringMatchesResourceTypePattern(resource, pattern)).toBe(true)

    //Then disabled calls never access the cache
    expect(spy).toHaveBeenCalledTimes(2)
  })

  it('replaces the cache on re-enable and after disable', () => {
    //Given an enabled cache used by a match
    const spy = vi.spyOn(ResourceTypeMatchCache.prototype, 'getOrCompute')
    enableResourceTypeMatchCache()
    resourceStringMatchesResourceTypePattern('*', 'pattern')

    //When re-enabling, then disabling and enabling again
    enableResourceTypeMatchCache(new ResourceTypeMatchCache(2))
    resourceStringMatchesResourceTypePattern('*', 'pattern')
    disableResourceTypeMatchCache()
    enableResourceTypeMatchCache()
    resourceStringMatchesResourceTypePattern('*', 'pattern')

    //Then each enable created a distinct cache
    expect(new Set(spy.mock.instances).size).toBe(3)
  })

  it('delegates to a caller-provided cache and propagates its errors', () => {
    //Given a custom cache that stores the result of the supplied computation
    const entries = new Map<string, boolean>()
    let computations = 0
    const custom: ResourceTypeMatchCacheProvider = {
      getOrCompute(resource, pattern, compute) {
        const key = JSON.stringify([resource, pattern])
        const cached = entries.get(key)
        if (cached !== undefined) {
          return cached
        }
        computations++
        const result = compute()
        entries.set(key, result)
        return result
      }
    }
    enableResourceTypeMatchCache(custom)

    //When a non-matching pair is evaluated twice
    const resource = 'arn:aws:s3:::bucket'
    const pattern = 'arn:aws:ec2:::instance/${Id}'
    expect(resourceStringMatchesResourceTypePattern(resource, pattern)).toBe(false)
    expect(resourceStringMatchesResourceTypePattern(resource, pattern)).toBe(false)
    expect(computations).toBe(1)

    //Then exceptions from a replacement custom cache propagate to the caller
    enableResourceTypeMatchCache({
      getOrCompute() {
        throw new Error('custom cache failure')
      }
    })
    expect(() => resourceStringMatchesResourceTypePattern(resource, pattern)).toThrow(
      'custom cache failure'
    )
  })
})

describe('concrete resource component fast paths', () => {
  it.each([
    ['a:b/c', '${Bucket}/${Object}', true],
    ['a:b/c', '${Bucket}', false],
    ['/', '${Bucket}', false],
    ['key/', 'key/${KeyId}', false],
    ['KEY/abcd', 'key/${KeyId}', true],
    ['accesspoint/example/objects/a', 'accesspoint/${Name}/object/${Object}', false],
    ['x/y', '${invalid-name}', true],
    ['x', '${}', true],
    ['${open', '${open', true],
    ['😀/Ω', '😀/${Name}', true],
    ['ab', '${A}${B}', true],
    ['a', '${A}${B}', false]
  ])('matches %s against %s: %s', (resource, pattern, expected) => {
    //Given a concrete resource and a resource type component
    const resourceArn = `arn:aws:example:::${resource}`
    const patternArn = `arn:\${Partition}:example:::${pattern}`

    //When matching the ARN
    const result = resourceStringMatchesResourceTypePattern(resourceArn, patternArn)

    //Then the original component semantics hold
    expect(result).toBe(expected)
  })

  it('retains equally specific and wildcard resource type matches', () => {
    //Given overlapping types for a function and its versions
    const patterns = [
      'arn:${Partition}:lambda:${Region}:${Account}:function:${Name}',
      'arn:${Partition}:lambda:${Region}:${Account}:function:${Name}:${Alias}',
      'arn:${Partition}:lambda:${Region}:${Account}:function:${Name}:${Version}'
    ]

    //When matching a concrete or wildcard version
    const concrete = mostSpecificMatchingResourceTypePatterns(
      'arn:aws:lambda:us-east-1:123:function:f:7',
      patterns
    )
    const wildcard = mostSpecificMatchingResourceTypePatterns(
      'arn:aws:lambda:us-east-1:123:function:f:?',
      patterns
    )

    //Then equally specific types remain, and wildcard inputs retain all matches
    expect(concrete).toEqual(patterns.slice(1))
    expect(wildcard).toEqual(patterns)
  })
})

const resourceStringMatchesResourcePatternTests: {
  pattern: string
  matches: { [resourceString: string]: boolean }
}[] = [
  {
    pattern: '*',
    matches: {
      'arn:${Partition}:s3:::${BucketName}': true,
      'arn:${Partition}:s3:::${BucketName}/${ObjectName}': true,
      'arn:${Partition}:s3:${Region}:${Account}:accesspoint/${AccessPointName}': true,
      'arn:${Partition}:s3:${Region}:${Account}:accesspoint/${AccessPointName}/object/${ObjectName}': true,
      'arn:${Partition}:ec2:${Region}:${Account}:instance/${InstanceId}': true,
      'arn:${Partition}:ec2:${Region}:${Account}:elastic-ip/${AllocationId}': true,
      'arn:${Partition}:ec2:${Region}:${Account}:volume/${VolumeId}': true,
      'arn:${Partition}:lambda:${Region}:${Account}:function:${FunctionName}': true,
      'arn:${Partition}:lambda:${Region}:${Account}:function:${FunctionName}:${Version}': true,
      'arn:${Partition}:sqs:${Region}:${Account}:${QueueName}': true,
      'arn:${Partition}:kms:${Region}:${Account}:key/${KeyId}': true,
      'arn:${Partition}:kms:${Region}:${Account}:alias/${AliasName}': true
    }
  },
  {
    pattern: 'arn:aws:s3:::*',
    matches: {
      'arn:${Partition}:s3:::${BucketName}': true,
      'arn:${Partition}:s3:::${BucketName}/${ObjectName}': true,
      'arn:${Partition}:s3:${Region}:${Account}:accesspoint/${AccessPointName}': false,
      'arn:${Partition}:s3:${Region}:${Account}:accesspoint/${AccessPointName}/object/${ObjectName}': false,
      'arn:${Partition}:ec2:${Region}:${Account}:instance/${InstanceId}': false,
      'arn:${Partition}:lambda:${Region}:${Account}:function:${FunctionName}': false,
      'arn:${Partition}:sqs:${Region}:${Account}:${QueueName}': false,
      'arn:${Partition}:kms:${Region}:${Account}:key/${KeyId}': false
    }
  },
  {
    pattern: 'arn:aws:s3:::my-bucket/*',
    matches: {
      'arn:${Partition}:s3:::${BucketName}': false,
      'arn:${Partition}:s3:::${BucketName}/${ObjectName}': true,
      'arn:${Partition}:s3:${Region}:${Account}:accesspoint/${AccessPointName}': false,
      'arn:${Partition}:s3:${Region}:${Account}:accesspoint/${AccessPointName}/object/${ObjectName}': false,
      'arn:${Partition}:ec2:${Region}:${Account}:instance/${InstanceId}': false,
      'arn:${Partition}:lambda:${Region}:${Account}:function:${FunctionName}': false,
      'arn:${Partition}:sqs:${Region}:${Account}:${QueueName}': false
    }
  },
  {
    pattern: 'arn:aws:s3:::*-prod-logs-*/*',
    matches: {
      'arn:${Partition}:s3:::${BucketName}': false,
      'arn:${Partition}:s3:::${BucketName}/${ObjectName}': true,
      'arn:${Partition}:s3:${Region}:${Account}:accesspoint/${AccessPointName}': false,
      'arn:${Partition}:s3:${Region}:${Account}:accesspoint/${AccessPointName}/object/${ObjectName}': false,
      'arn:${Partition}:ec2:${Region}:${Account}:instance/${InstanceId}': false
    }
  },
  {
    pattern: 'arn:aws:s3:*:*:accesspoint/*',
    matches: {
      'arn:${Partition}:s3:${Region}:${Account}:accesspoint/${AccessPointName}': true,
      'arn:${Partition}:s3:${Region}:${Account}:accesspoint/${AccessPointName}/object/${ObjectName}': true,
      'arn:${Partition}:s3:::${BucketName}': false,
      'arn:${Partition}:s3:::${BucketName}/${ObjectName}': false,
      'arn:${Partition}:ec2:${Region}:${Account}:instance/${InstanceId}': false,
      'arn:${Partition}:lambda:${Region}:${Account}:function:${FunctionName}': false
    }
  },
  {
    pattern: 'arn:aws:ec2:*:*:instance/*',
    matches: {
      'arn:${Partition}:ec2:${Region}:${Account}:instance/${InstanceId}': true,
      'arn:${Partition}:ec2:${Region}:${Account}:elastic-ip/${AllocationId}': false,
      'arn:${Partition}:ec2:${Region}:${Account}:volume/${VolumeId}': false,
      'arn:${Partition}:s3:::${BucketName}': false,
      'arn:${Partition}:lambda:${Region}:${Account}:function:${FunctionName}': false
    }
  },
  {
    pattern: 'arn:aws:ec2:us-*-*:*:volume/vol-*',
    matches: {
      'arn:${Partition}:ec2:${Region}:${Account}:volume/${VolumeId}': true,
      'arn:${Partition}:ec2:${Region}:${Account}:instance/${InstanceId}': false,
      'arn:${Partition}:ec2:${Region}:${Account}:elastic-ip/${AllocationId}': false,
      'arn:${Partition}:sqs:${Region}:${Account}:${QueueName}': false
    }
  },
  {
    pattern: 'arn:aws:lambda:*:*:function:iam-*',
    matches: {
      'arn:${Partition}:lambda:${Region}:${Account}:function:${FunctionName}': true,
      'arn:${Partition}:lambda:${Region}:${Account}:function:${FunctionName}:${Version}': true,
      'arn:${Partition}:s3:::${BucketName}': false,
      'arn:${Partition}:ec2:${Region}:${Account}:instance/${InstanceId}': false
    }
  },
  {
    pattern: 'arn:aws:sqs:*:*:*',
    matches: {
      'arn:${Partition}:sqs:${Region}:${Account}:${QueueName}': true,
      'arn:${Partition}:lambda:${Region}:${Account}:function:${FunctionName}': false,
      'arn:${Partition}:s3:::${BucketName}': false,
      'arn:${Partition}:kms:${Region}:${Account}:key/${KeyId}': false
    }
  },
  {
    pattern: 'arn:aws:kms:*:*:key/*',
    matches: {
      'arn:${Partition}:kms:${Region}:${Account}:key/${KeyId}': true,
      'arn:${Partition}:kms:${Region}:${Account}:alias/${AliasName}': false,
      'arn:${Partition}:s3:::${BucketName}': false,
      'arn:${Partition}:lambda:${Region}:${Account}:function:${FunctionName}': false
    }
  },
  {
    pattern: 'arn:aws:kms:*:*:alias/abac-*',
    matches: {
      'arn:${Partition}:kms:${Region}:${Account}:alias/${AliasName}': true,
      'arn:${Partition}:kms:${Region}:${Account}:key/${KeyId}': false,
      'arn:${Partition}:s3:::${BucketName}': false
    }
  },
  {
    pattern: 'arn:aws:s3:::bucket/',
    matches: {
      'arn:${Partition}:s3:::${BucketName}': false,
      'arn:${Partition}:s3:::${BucketName}/${ObjectName}': false
    }
  },
  {
    pattern: 'arn:aws:s3:::examplebucket/public/*',
    matches: {
      'arn:${Partition}:s3:::${BucketName}/${ObjectName}': true
    }
  },
  // Single-variable resource components do not absorb separators, preserving S3 bucket vs object matching.
  {
    pattern: 'arn:aws:s3:::my-bucket/path/to/object.txt',
    matches: {
      'arn:${Partition}:s3:::${BucketName}': false,
      'arn:${Partition}:s3:::${BucketName}/${ObjectName}': true
    }
  },
  {
    pattern: 'arn:aws:sqs:us-east-1:123456789012:queue/subpath',
    matches: {
      'arn:${Partition}:sqs:${Region}:${Account}:${QueueName}': false
    }
  },
  {
    pattern: 'arn:aws:sqs:us-east-1:123456789012:queue:subpath',
    matches: {
      'arn:${Partition}:sqs:${Region}:${Account}:${QueueName}': false
    }
  },
  // IAM wildcards in resource strings are supported, including ? and adjacent wildcard tokens.
  {
    pattern: 'arn:aws:s3:::my-bucke?',
    matches: {
      'arn:${Partition}:s3:::${BucketName}': true,
      'arn:${Partition}:s3:::${BucketName}/${ObjectName}': false
    }
  },
  {
    pattern: 'arn:aws:s3:::my-buck?t/*?',
    matches: {
      'arn:${Partition}:s3:::${BucketName}': false,
      'arn:${Partition}:s3:::${BucketName}/${ObjectName}': true
    }
  },
  {
    pattern: 'arn:aws:s3:::my-bucket/**',
    matches: {
      'arn:${Partition}:s3:::${BucketName}': false,
      'arn:${Partition}:s3:::${BucketName}/${ObjectName}': true
    }
  },
  {
    pattern: 'arn:aws:s3:::my-bucket/?*',
    matches: {
      'arn:${Partition}:s3:::${BucketName}/${ObjectName}': true
    }
  },
  // Static resource type pattern text is literal, even when it contains regex metacharacters.
  {
    pattern: 'arn:aws:proton:us-east-1:123456789012:environment-template/my-template:1.0',
    matches: {
      'arn:${Partition}:proton:${Region}:${Account}:environment-template/${TemplateName}:${MajorVersionId}.${MinorVersionId}': true
    }
  },
  {
    pattern: 'arn:aws:proton:us-east-1:123456789012:environment-template/my-template:1X0',
    matches: {
      'arn:${Partition}:proton:${Region}:${Account}:environment-template/${TemplateName}:${MajorVersionId}.${MinorVersionId}': false
    }
  },
  {
    pattern: 'arn:aws:apigateway:us-east-1::/domainnames/example.com+abc/basepathmappings/root',
    matches: {
      'arn:${Partition}:apigateway:${Region}::/domainnames/${DomainName}+${DomainIdentifier}/basepathmappings/${BasePath}': true
    }
  },
  // Resource type variables can span resource-component separators before later static components.
  {
    pattern:
      'arn:aws:logs:us-east-1:123456789012:log-group:/aws/lambda/myFunction:log-stream:fh389r7cj292h',
    matches: {
      'arn:${Partition}:logs:${Region}:${Account}:log-group:${LogGroupName}:log-stream:${LogStreamName}': true,
      // This helper checks a single pattern in isolation. Choosing the most specific match
      // from all resource type patterns belongs in callers with that broader context.
      'arn:${Partition}:logs:${Region}:${Account}:log-group:${LogGroupName}': true,
      'arn:${Partition}:logs:${Region}:${Account}:destination:${DestinationName}': false
    }
  },
  {
    pattern: 'arn:aws:logs:us-east-1:123456789012:log-group:custom:group:name:log-stream:stream-id',
    matches: {
      'arn:${Partition}:logs:${Region}:${Account}:log-group:${LogGroupName}:log-stream:${LogStreamName}': true,
      'arn:${Partition}:logs:${Region}:${Account}:log-group:${LogGroupName}': true,
      'arn:${Partition}:logs:${Region}:${Account}:destination:${DestinationName}': false
    }
  },
  {
    pattern: 'arn:aws:logs:us-east-1:123456789012:log-group:/aws/lambda/myFunction',
    matches: {
      'arn:${Partition}:logs:${Region}:${Account}:log-group:${LogGroupName}': true,
      'arn:${Partition}:logs:${Region}:${Account}:log-group:${LogGroupName}:log-stream:${LogStreamName}': false
    }
  },
  {
    pattern: 'arn:aws:logs:us-east-1:123456789012:log-group:/aws/lambda/*:log-stream:*',
    matches: {
      'arn:${Partition}:logs:${Region}:${Account}:log-group:${LogGroupName}:log-stream:${LogStreamName}': true,
      'arn:${Partition}:logs:${Region}:${Account}:log-group:${LogGroupName}': true,
      'arn:${Partition}:logs:${Region}:${Account}:destination:${DestinationName}': false
    }
  },
  // Static ARN resource-type labels can differ in case between iam-data and concrete AWS ARNs.
  {
    pattern:
      'arn:AWS:GuardDuty:us-east-1:123456789012:detector/example-detector/publishingDestination/example-destination',
    matches: {
      'arn:${Partition}:guardduty:${Region}:${Account}:detector/${DetectorId}/publishingdestination/${PublishingDestinationId}': true
    }
  },
  {
    pattern:
      'arn:aws:guardduty:us-east-1:123456789012:detector/example-detector/publishingdestination/example-destination',
    matches: {
      'arn:${Partition}:guardduty:${Region}:${Account}:detector/${DetectorId}/publishingDestination/${PublishingDestinationId}': true
    }
  },
  // A trailing variable spans slashes, so a sub-resource ARN matches its own
  // type AND its parent's. Disambiguating between the two needs the service's
  // full type list and belongs in callers that choose one type.
  {
    pattern:
      'arn:aws:dynamodb:us-east-1:123456789012:table/SyntheticSubscribers/stream/2024-01-01T00:00:00.000',
    matches: {
      'arn:${Partition}:dynamodb:${Region}:${Account}:table/${TableName}/stream/${StreamLabel}': true,
      // The trailing ${TableName} absorbs the stream suffix.
      'arn:${Partition}:dynamodb:${Region}:${Account}:table/${TableName}': true,
      'arn:${Partition}:dynamodb:${Region}:${Account}:table/${TableName}/index/${IndexName}': false,
      'arn:${Partition}:dynamodb:${Region}:${Account}:table/${TableName}/backup/${BackupName}': false
    }
  },
  // S3 access point objects: the trailing variables absorb slashes.
  {
    pattern: 'arn:aws:s3:us-east-1:123456789012:accesspoint/example-ap/object/a/b/c.txt',
    matches: {
      // The trailing ${AccessPointName} absorbs the object suffix.
      'arn:${Partition}:s3:${Region}:${Account}:accesspoint/${AccessPointName}': true,
      'arn:${Partition}:s3:${Region}:${Account}:accesspoint/${AccessPointName}/object/${ObjectName}': true,
      'arn:${Partition}:s3:::${BucketName}': false,
      'arn:${Partition}:s3:::${BucketName}/${ObjectName}': false
    }
  }
]

describe('resourceStringMatchesResourcePattern', () => {
  it('matches supplementary case variants in literal resource type patterns', () => {
    //Given resource and type-pattern literals containing a supplementary case pair
    const resource = 'arn:aws:example:us-east-1:123456789012:𐐀/item'
    const pattern = 'arn:aws:example:us-east-1:123456789012:𐐨/${Name}'

    //When checking compatibility
    const matches = resourceStringMatchesResourceTypePattern(resource, pattern)

    //Then each supplementary character is compared as a single code point
    expect(matches).toBe(true)
  })
  for (const testCase of resourceStringMatchesResourcePatternTests) {
    describe(`Pattern: ${testCase.pattern}`, () => {
      for (const [arnFormat, expectedResult] of Object.entries(testCase.matches)) {
        it(`should return ${expectedResult} for resource string: ${arnFormat}`, () => {
          // Given a resource pattern and resource string
          const resourceString = testCase.pattern
          const resourcePattern = arnFormat

          // When checking if the resource string matches the pattern
          const result = resourceStringMatchesResourceTypePattern(resourceString, resourcePattern)

          // Then the result should match the expected result
          expect(result).toBe(expectedResult)
        })
      }
    })
  }
})

const mostSpecificMatchingResourceTypePatternsTests: {
  name: string
  resourceString: string
  resourcePatterns: string[]
  expected: string[]
}[] = [
  {
    name: 'returns the log stream pattern instead of the parent log group pattern',
    resourceString:
      'arn:aws:logs:us-east-1:123456789012:log-group:/aws/lambda/myFunction:log-stream:fh389r7cj292h',
    resourcePatterns: [
      'arn:${Partition}:logs:${Region}:${Account}:log-group:${LogGroupName}',
      'arn:${Partition}:logs:${Region}:${Account}:log-group:${LogGroupName}:log-stream:${LogStreamName}',
      'arn:${Partition}:logs:${Region}:${Account}:destination:${DestinationName}'
    ],
    expected: [
      'arn:${Partition}:logs:${Region}:${Account}:log-group:${LogGroupName}:log-stream:${LogStreamName}'
    ]
  },
  {
    name: 'returns the DynamoDB stream pattern instead of the parent table pattern',
    resourceString:
      'arn:aws:dynamodb:us-east-1:123456789012:table/SyntheticSubscribers/stream/2024-01-01T00:00:00.000',
    resourcePatterns: [
      'arn:${Partition}:dynamodb:${Region}:${Account}:table/${TableName}',
      'arn:${Partition}:dynamodb:${Region}:${Account}:table/${TableName}/index/${IndexName}',
      'arn:${Partition}:dynamodb:${Region}:${Account}:table/${TableName}/stream/${StreamLabel}'
    ],
    expected: [
      'arn:${Partition}:dynamodb:${Region}:${Account}:table/${TableName}/stream/${StreamLabel}'
    ]
  },
  {
    name: 'returns the S3 access point object pattern instead of the parent access point pattern',
    resourceString: 'arn:aws:s3:us-east-1:123456789012:accesspoint/example-ap/object/a/b/c.txt',
    resourcePatterns: [
      'arn:${Partition}:s3:${Region}:${Account}:accesspoint/${AccessPointName}',
      'arn:${Partition}:s3:${Region}:${Account}:accesspoint/${AccessPointName}/object/${ObjectName}',
      'arn:${Partition}:s3:::${BucketName}',
      'arn:${Partition}:s3:::${BucketName}/${ObjectName}'
    ],
    expected: [
      'arn:${Partition}:s3:${Region}:${Account}:accesspoint/${AccessPointName}/object/${ObjectName}'
    ]
  },
  {
    name: 'returns the S3 object pattern instead of the bucket pattern',
    resourceString: 'arn:aws:s3:::my-bucket/path/to/object.txt',
    resourcePatterns: [
      'arn:${Partition}:s3:::${BucketName}',
      'arn:${Partition}:s3:::${BucketName}/${ObjectName}'
    ],
    expected: ['arn:${Partition}:s3:::${BucketName}/${ObjectName}']
  },
  {
    name: 'returns the colon-delimited child pattern instead of the parent pattern',
    resourceString: 'arn:aws:batch:us-east-1:123456789012:job-definition/synthetic-definition:3',
    resourcePatterns: [
      'arn:${Partition}:batch:${Region}:${Account}:job-definition/${JobDefinitionName}',
      'arn:${Partition}:batch:${Region}:${Account}:job-definition/${JobDefinitionName}:${Revision}'
    ],
    expected: [
      'arn:${Partition}:batch:${Region}:${Account}:job-definition/${JobDefinitionName}:${Revision}'
    ]
  },
  {
    name: 'returns the parent pattern for a colon-delimited parent ARN',
    resourceString: 'arn:aws:batch:us-east-1:123456789012:job-definition/synthetic-definition',
    resourcePatterns: [
      'arn:${Partition}:batch:${Region}:${Account}:job-definition/${JobDefinitionName}',
      'arn:${Partition}:batch:${Region}:${Account}:job-definition/${JobDefinitionName}:${Revision}'
    ],
    expected: ['arn:${Partition}:batch:${Region}:${Account}:job-definition/${JobDefinitionName}']
  },
  {
    name: 'returns the child pattern when the parent pattern ends with a delimiter',
    resourceString:
      'arn:aws:cassandra:us-east-1:123456789012:/keyspace/synthetic-keyspace/table/synthetic-table',
    resourcePatterns: [
      'arn:${Partition}:cassandra:${Region}:${Account}:/keyspace/${KeyspaceName}/',
      'arn:${Partition}:cassandra:${Region}:${Account}:/keyspace/${KeyspaceName}/table/${TableName}'
    ],
    expected: [
      'arn:${Partition}:cassandra:${Region}:${Account}:/keyspace/${KeyspaceName}/table/${TableName}'
    ]
  },
  {
    name: 'returns the parent pattern for a parent ARN ending with a delimiter',
    resourceString: 'arn:aws:cassandra:us-east-1:123456789012:/keyspace/synthetic-keyspace/',
    resourcePatterns: [
      'arn:${Partition}:cassandra:${Region}:${Account}:/keyspace/${KeyspaceName}/',
      'arn:${Partition}:cassandra:${Region}:${Account}:/keyspace/${KeyspaceName}/table/${TableName}'
    ],
    expected: ['arn:${Partition}:cassandra:${Region}:${Account}:/keyspace/${KeyspaceName}/']
  },
  {
    name: 'keeps every matching type for a wildcard resource',
    resourceString: 'arn:aws:dynamodb:us-east-1:123456789012:table/*',
    resourcePatterns: [
      'arn:${Partition}:dynamodb:${Region}:${Account}:table/${TableName}',
      'arn:${Partition}:dynamodb:${Region}:${Account}:table/${TableName}/stream/${StreamLabel}'
    ],
    expected: [
      'arn:${Partition}:dynamodb:${Region}:${Account}:table/${TableName}',
      'arn:${Partition}:dynamodb:${Region}:${Account}:table/${TableName}/stream/${StreamLabel}'
    ]
  },
  {
    name: 'keeps multiple equally specific matching patterns',
    resourceString: 'arn:aws:example:us-east-1:123456789012:thing/root/child/leaf',
    resourcePatterns: [
      'arn:${Partition}:example:${Region}:${Account}:thing/${ThingName}',
      'arn:${Partition}:example:${Region}:${Account}:thing/${ThingName}/child/${ChildName}',
      'arn:${Partition}:example:${Region}:${Account}:thing/${ThingName}/child/${OtherChildName}'
    ],
    expected: [
      'arn:${Partition}:example:${Region}:${Account}:thing/${ThingName}/child/${ChildName}',
      'arn:${Partition}:example:${Region}:${Account}:thing/${ThingName}/child/${OtherChildName}'
    ]
  },
  {
    name: 'preserves input order for remaining most-specific matches',
    resourceString: 'arn:aws:example:us-east-1:123456789012:thing/root/child/leaf',
    resourcePatterns: [
      'arn:${Partition}:example:${Region}:${Account}:thing/${ThingName}/child/${OtherChildName}',
      'arn:${Partition}:example:${Region}:${Account}:thing/${ThingName}',
      'arn:${Partition}:example:${Region}:${Account}:thing/${ThingName}/child/${ChildName}'
    ],
    expected: [
      'arn:${Partition}:example:${Region}:${Account}:thing/${ThingName}/child/${OtherChildName}',
      'arn:${Partition}:example:${Region}:${Account}:thing/${ThingName}/child/${ChildName}'
    ]
  },
  {
    name: 'filters out non-matching patterns before reducing specificity',
    resourceString: 'arn:aws:kms:us-east-1:123456789012:key/1234abcd',
    resourcePatterns: [
      'arn:${Partition}:kms:${Region}:${Account}:alias/${AliasName}',
      'arn:${Partition}:kms:${Region}:${Account}:key/${KeyId}',
      'arn:${Partition}:s3:::${BucketName}'
    ],
    expected: ['arn:${Partition}:kms:${Region}:${Account}:key/${KeyId}']
  },
  {
    name: 'returns an empty array when no patterns match',
    resourceString: 'arn:aws:kms:us-east-1:123456789012:key/1234abcd',
    resourcePatterns: [
      'arn:${Partition}:s3:::${BucketName}',
      'arn:${Partition}:lambda:${Region}:${Account}:function:${FunctionName}'
    ],
    expected: []
  }
]

describe('regionless Bedrock foundation model resource types', () => {
  const pattern = 'arn:${Partition}:bedrock:${Region}::foundation-model/${ResourceId}'

  it.each([
    'arn:aws:bedrock:::foundation-model/example.model-v1:0',
    'arn:aws-cn:bedrock:::foundation-model/example.model-v1:0',
    'arn:aws:bedrock:us-east-1::foundation-model/example.model-v1:0',
    'arn:aws:bedrock:::foundation-model/*',
    'arn:aws:bedrock:::foundation-model/?',
    'arn:aws:bedrock:::foundation-model/model*',
    'arn:aws:bedrock:::foundation-model/model?',
    'arn:*:bedrock:::foundation-model/example',
    'arn:aws:bedrock:::foundation-model/model/child',
    'arn:aws:bedrock:::foundation-model/${Model}',
    'arn:aws:bedrock:::foundation-model/example::nested'
  ])('matches the catalog pattern for %s', (resource) => {
    //Given a regional or regionless foundation model resource
    //When matching against its catalog ARN pattern
    const matches = resourceStringMatchesResourceTypePattern(resource, pattern)

    //Then the type is compatible
    expect(matches).toBe(true)
  })

  it.each([
    'arn:aws:bedrock:::foundation-model/',
    'arn:aws:bedrock::123456789012:foundation-model/example',
    'arn:aws:bedrock:::inference-profile/example'
  ])('does not match an unrelated or incomplete ARN %s', (resource) => {
    //Given an unrelated or incomplete resource
    //When matching the catalog foundation model pattern
    const matches = resourceStringMatchesResourceTypePattern(resource, pattern)

    //Then the type is incompatible
    expect(matches).toBe(false)
  })

  it('selects the foundation model pattern among candidate resource types', () => {
    //Given a global model and a separate guardrail catalog pattern
    const resource = 'arn:aws:bedrock:::foundation-model/example.model-v1:0'
    const guardrailPattern = 'arn:${Partition}:bedrock:${Region}:${Account}:guardrail/${Id}'

    //When selecting matching resource types
    const matches = mostSpecificMatchingResourceTypePatterns(resource, [pattern, guardrailPattern])

    //Then only the foundation model pattern matches
    expect(matches).toEqual([pattern])
  })

  it('does not relax the region requirement for account-scoped model patterns', () => {
    //Given an account-scoped model pattern and a regionless resource
    const resource = 'arn:aws:bedrock::123456789012:foundation-model/example'
    const accountPattern =
      'arn:${Partition}:bedrock:${Region}:${Account}:foundation-model/${ResourceId}'

    //When matching the resource against the account-scoped pattern
    const matches = resourceStringMatchesResourceTypePattern(resource, accountPattern)

    //Then the missing region remains incompatible
    expect(matches).toBe(false)
  })

  it('does not relax the region requirement for other Bedrock resource types', () => {
    //Given a regionless Bedrock custom model ARN
    const resource = 'arn:aws:bedrock:::custom-model/example'
    const customPattern = 'arn:${Partition}:bedrock:${Region}::custom-model/${ResourceId}'

    //When matching its catalog pattern
    const matches = resourceStringMatchesResourceTypePattern(resource, customPattern)

    //Then the normal region requirement applies
    expect(matches).toBe(false)
  })

  it('does not allow an empty region for unrelated catalog patterns', () => {
    //Given another service's regional resource type
    const resource = 'arn:aws:lambda::123456789012:function:example'
    const regionalPattern = 'arn:${Partition}:lambda:${Region}:${Account}:function:${FunctionName}'

    //When matching an ARN without a region
    const matches = resourceStringMatchesResourceTypePattern(resource, regionalPattern)

    //Then the regional requirement remains enforced
    expect(matches).toBe(false)
  })
})

describe('SSM parameter root path', () => {
  const pattern =
    'arn:${Partition}:ssm:${Region}:${Account}:parameter/${ParameterNameWithoutLeadingSlash}'

  it.each([
    ['arn:aws:ssm:us-east-1:123456789012:parameter/', true],
    ['arn:aws:ssm:us-east-1:123456789012:parameter/db/', true],
    ['arn:aws:ssm:us-east-1:123456789012:parameter', false],
    ['arn:aws:ssm::123456789012:parameter/', false],
    ['arn:aws:ssm:us-east-1:123456789012:document/', false]
  ])('matches %s against the parameter resource type: %s', (resource, expected) => {
    //Given the root path ARN, a nested path ARN, and ARNs that name no path
    //When matching the parameter resource type
    const matches = resourceStringMatchesResourceTypePattern(resource, pattern)

    //Then only paths match
    expect(matches).toBe(expected)
  })
})

describe('mostSpecificMatchingResourceTypePatterns', () => {
  for (const testCase of mostSpecificMatchingResourceTypePatternsTests) {
    it(testCase.name, () => {
      // Given a resource string and candidate resource type patterns
      const resourceString = testCase.resourceString
      const resourcePatterns = testCase.resourcePatterns

      // When the patterns are reduced to the most specific matches
      const result = mostSpecificMatchingResourceTypePatterns(resourceString, resourcePatterns)

      // Then only the most specific matching patterns are returned
      expect(result).toEqual(testCase.expected)
    })
  }
})
