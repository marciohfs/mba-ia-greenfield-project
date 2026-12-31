import { ApiProperty } from '@nestjs/swagger';

export class UploadPartDto {
  @ApiProperty({ type: 'integer', example: 1 })
  partNumber: number;

  @ApiProperty({ example: 'http://minio:9000/streamtube/videos/...' })
  uploadUrl: string;
}

export class UploadInitiationResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'dQw4w9WgXcQ' })
  slug: string;

  @ApiProperty()
  uploadId: string;

  @ApiProperty({ type: [UploadPartDto] })
  parts: UploadPartDto[];
}
