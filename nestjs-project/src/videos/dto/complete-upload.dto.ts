import { Type } from 'class-transformer';
import { IsArray, IsInt, IsString, Min, ValidateNested } from 'class-validator';

export class CompletedPartDto {
  /** ETag returned by the storage after uploading the part. */
  @IsString()
  ETag: string;

  /** Part number (1-based). */
  @IsInt()
  @Min(1)
  PartNumber: number;
}

export class CompleteUploadDto {
  /** Multipart upload id returned by POST /videos. */
  @IsString()
  uploadId: string;

  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CompletedPartDto)
  parts: CompletedPartDto[];
}
