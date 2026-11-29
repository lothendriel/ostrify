import { useMutation } from "@tanstack/react-query";
import { BlossomUploader } from '@nostrify/nostrify/uploaders';

import { useCurrentUser } from "./useCurrentUser";
import { useAppContext } from "./useAppContext";
import { getEffectiveBlossomServers } from "@/lib/appBlossom";

export function useUploadFile() {
  const { user } = useCurrentUser();
  const { config } = useAppContext();

  return useMutation({
    mutationFn: async (file: File) => {
      if (!user) {
        throw new Error('Must be logged in to upload files');
      }

      const servers = getEffectiveBlossomServers(
        config.blossomServerMetadata,
        config.useAppBlossomServers,
        config.primaryBlossomServer,
      );

      if (servers.length === 0) {
        throw new Error('No Blossom servers configured');
      }

      // BlossomUploader races its servers in parallel, so use one server per
      // attempt to ensure the chosen primary actually receives the first upload.
      const errors: unknown[] = [];
      for (const server of servers) {
        try {
          const uploader = new BlossomUploader({ servers: [server], signer: user.signer });
          return await uploader.upload(file);
        } catch (error) {
          errors.push(error);
        }
      }
      throw new AggregateError(errors, 'Upload failed on all configured Blossom servers.');
    },
  });
}
