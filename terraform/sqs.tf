
resource "aws_sqs_queue" "orders_csv_import_dlq" {
  name                      = "orders-csv-import-dlq"
  message_retention_seconds = 1209600
}

resource "aws_sqs_queue" "orders_csv_import" {
  name                       = "orders-csv-import-queue"
  visibility_timeout_seconds = 360
  message_retention_seconds  = 345600

  redrive_policy = jsonencode({
    deadLetterTargetArn = aws_sqs_queue.orders_csv_import_dlq.arn
    maxReceiveCount     = 3
  })
}


resource "aws_sqs_queue_policy" "orders_csv_import" {
  queue_url = aws_sqs_queue.orders_csv_import.id

  policy = jsonencode({
    Version = "2012-10-17"

    Statement = [
      {
        Effect = "Allow"

        Principal = {
          Service = "s3.amazonaws.com"
        }

        Action = "sqs:SendMessage"

        Resource = aws_sqs_queue.orders_csv_import.arn

        Condition = {
          ArnEquals = {
            "aws:SourceArn" = data.aws_s3_bucket.avatar_bucket.arn
          }

          StringEquals = {
            "aws:SourceAccount" = data.aws_caller_identity.current.account_id
          }
        }
      }
    ]
  })
}


resource "aws_s3_bucket_notification" "orders_csv_import" {
  bucket = data.aws_s3_bucket.avatar_bucket.id

  queue {
    queue_arn     = aws_sqs_queue.orders_csv_import.arn
    events        = ["s3:ObjectCreated:*"]
    filter_prefix = "orders/imports/"
  }

  depends_on = [
    aws_sqs_queue_policy.orders_csv_import
  ]
}

